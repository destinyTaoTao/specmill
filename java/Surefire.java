import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Arrays;
import java.util.Base64;
import java.util.Set;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;
import org.w3c.dom.Node;

// Run with the user's JDK in source-file mode. Never load classes from the project.
// Only bounded case identifiers and results cross stdout, never logs or XML properties.
final class Surefire extends SimpleFileVisitor<Path> {
    // Never guess from a message, a stack trace or the suffix of a custom class.
    private static final Set<String> ASSERTIONS = Set.of("java.lang.AssertionError",
        "org.opentest4j.AssertionFailedError", "org.opentest4j.MultipleFailuresError",
        "junit.framework.AssertionFailedError", "junit.framework.ComparisonFailure", "org.junit.ComparisonFailure");
    private final Path root;
    private final String suffix;
    private final DocumentBuilder reader;
    private final Set<String> preview;
    private int directories, files, rows;
    private long bytes;

    private Surefire(String path, String token, Set<String> preview) throws Exception {
        this.preview = preview;
        root = Path.of(path).toRealPath();
        suffix = token;
        DocumentBuilderFactory factory = DocumentBuilderFactory.newDefaultInstance();
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        factory.setAttribute("jdk.xml.maxElementDepth", "32");
        reader = factory.newDocumentBuilder();
    }

    public static void main(String[] args) {
        try {
            Surefire scan = new Surefire(args[0], args[1], Set.of(Arrays.copyOfRange(args, 2, args.length)));
            Files.walkFileTree(scan.root, scan);
        } catch (Exception invalid) {
            System.exit(2);
        }
    }

    @Override public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attributes) {
        check(++directories <= 20000 && dir.getNameCount() - root.getNameCount() <= 48);
        if (dir.equals(root)) return FileVisitResult.CONTINUE;
        String name = dir.getFileName().toString();
        if (Set.of(".git", "node_modules", ".venv").contains(name) || attributes.isOther())
            return FileVisitResult.SKIP_SUBTREE;
        if (!name.equals("target")) return FileVisitResult.CONTINUE;
        Path module = dir.getParent();
        Path reports = dir.resolve("surefire-reports");
        if (Files.isRegularFile(module.resolve("pom.xml"), LinkOption.NOFOLLOW_LINKS)
                && Files.isDirectory(reports, LinkOption.NOFOLLOW_LINKS)) {
            try {
                check(reports.toRealPath().equals(reports));
                try (DirectoryStream<Path> matches = Files.newDirectoryStream(reports, "TEST-*-" + suffix + ".xml")) {
                    String path = root.relativize(module).toString().replace('\\', '/');
                    for (Path file : matches) {
                        if (!preview.isEmpty()) {
                            String filename = file.getFileName().toString();
                            String suite = filename.substring(5, filename.length() - suffix.length() - 5);
                            if (!preview.contains(path.isEmpty() ? suite : path + ":" + suite)) continue;
                        }
                        parse(file, path);
                    }
                }
            } catch (Exception invalid) {
                throw new IllegalArgumentException(invalid);
            }
        }
        return FileVisitResult.SKIP_SUBTREE;
    }

    private static void check(boolean valid) {
        if (!valid) throw new IllegalArgumentException();
    }

    private static String encode(String text) {
        return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
    }

    private String marked(String value) {
        String end = "(" + suffix + ")";
        check(value.endsWith(end) && value.length() > end.length());
        return value.substring(0, value.length() - end.length());
    }

    private static boolean metadata(String tag) {
        return tag.equals("system-out") || tag.equals("system-err") || tag.equals("properties");
    }

    // A hint for the owner only. Never accept a path or a free-form
    // exception message as the source location of a failed assertion.
    private static int testLine(Node failure, String owner, String method, String source) {
        if (owner.length() > 500 || method.length() > 300 ||
                !source.matches("[\\p{L}_][\\p{L}\\p{N}_.]*") || !method.matches("[\\p{L}_$][\\p{L}\\p{N}_$]*")) return 0;
        String file = source.substring(source.lastIndexOf('.') + 1) + ".java:";
        String prefix = "at " + owner + "." + method + "(" + file;
        int found = 0;
        var lines = failure.getTextContent().lines().limit(512).iterator();
        while (lines.hasNext()) {
            String frame = lines.next().strip();
            if (!frame.startsWith(prefix) || !frame.endsWith(")")) continue;
            String number = frame.substring(prefix.length(), frame.length() - 1);
            if (found != 0 || !number.matches("[1-9][0-9]{0,6}")) return 0;
            found = Integer.parseInt(number);
        }
        return found;
    }

    private void parse(Path file, String module) throws Exception {
        check(++files <= 1000 && Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS));
        byte[] data;
        int limit = 16 * 1024 * 1024;
        try (var stream = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
            data = stream.readNBytes(limit + 1);
        }
        bytes += data.length;
        check(data.length <= limit && bytes <= 64 * 1024 * 1024);
        Element suite = reader.parse(new ByteArrayInputStream(data)).getDocumentElement();
        check(suite.getTagName().equals("testsuite"));
        String suiteName = marked(suite.getAttribute("name"));
        String seconds = suite.getAttribute("time");
        long duration = seconds.matches("[0-9]{1,5}(\\.[0-9]{1,9})?") ? Math.round(Double.parseDouble(seconds) * 1000) : 0;
        for (String key : new String[]{"disabled", "flakes"}) {
            check(!suite.hasAttribute(key) || suite.getAttribute(key).equals("0"));
        }
        int count = 0, failed = 0, errors = 0, skipped = 0;
        for (Node node = suite.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (!(node instanceof Element) || metadata(node.getNodeName())) continue;
            Element test = (Element) node;
            check(test.getTagName().equals("testcase") && ++rows <= 5000);
            check(!test.hasAttribute("status") && !test.hasAttribute("result"));
            String owner = marked(test.getAttribute("classname"));
            // JUnit @Nested keeps the binary class name on the case while
            // Surefire selects and times the outer suite. Keep both identities.
            boolean nested = owner.length() <= 500 && owner.startsWith(suiteName + "$") && !suiteName.contains("$")
                && owner.substring(suiteName.length()).matches("(?:\\$[\\p{L}_][\\p{L}\\p{N}_]*)+");
            String source = nested ? suiteName : owner;
            String name = test.getAttribute("name");
            String status = "passed";
            int line = 0;
            count++;
            for (Node child = test.getFirstChild(); child != null; child = child.getNextSibling()) {
                if (!(child instanceof Element) || metadata(child.getNodeName())) continue;
                check(status.equals("passed"));
                switch (child.getNodeName()) {
                    case "failure":
                        failed++;
                        status = ASSERTIONS.contains(((Element) child).getAttribute("type")) ? "assertion" : "failure";
                        break;
                    case "error": errors++; status = "error"; break;
                    case "skipped": skipped++; status = "skipped"; break;
                    default: throw new IllegalArgumentException();
                }
                if (!status.equals("skipped")) line = testLine(child, owner, name, source);
            }
            String id = module.isEmpty() ? owner : module + ":" + owner;
            check(!name.isBlank() && name.length() <= 300 && id.length() <= 500);
            long suiteMs = count == 1 && suiteName.equals(source) ? duration : 0;
            String outer = nested ? "\t" + encode(module.isEmpty() ? source : module + ":" + source) : "";
            System.out.println(status + "\t" + encode(id) + "\t" + encode(name) + "\t" + line + "\t" + suiteMs + outer);
        }
        check(suite.getAttribute("tests").equals(Integer.toString(count))
            && suite.getAttribute("failures").equals(Integer.toString(failed))
            && suite.getAttribute("errors").equals(Integer.toString(errors))
            && suite.getAttribute("skipped").equals(Integer.toString(skipped)));
    }
}
