import type { TestRunner } from '../../shared/studio-checks.js';

function hasScript(text: string) {
  try {
    const test = JSON.parse(text.replace(/^\uFEFF/, ''))?.scripts?.test;
    return typeof test === 'string' && test.trim() && !/no test specified/i.test(test);
  } catch { return false; }
}

// unittest discover from the root only descends into importable packages.
function discoverable(path: string, files: Set<string>) {
  if (!/^(?:[\w]+\/)*test\w*\.py$/.test(path)) return false;
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    if (!files.has(path.slice(0, i) + '/__init__.py')) return false;
  }
  return true;
}

export async function detectRunner(files: Set<string>, focus: string[], read: (path: string) => Promise<string>) {
  const found: TestRunner[] = [];
  if (files.has('pom.xml')) found.push('maven');
  if (files.has('package.json') && hasScript(await read('package.json'))) found.push('npm');
  const paths = [...new Set([...focus.filter(path => files.has(path)), ...files])];
  const candidates = paths.filter(path => discoverable(path, files)).slice(0, 3);
  for (const path of candidates) {
    if (/^(?:import\s+unittest\b|from\s+unittest\b)/m.test(await read(path))) {
      found.push('python');
      break;
    }
  }
  // Conventional JS filenames alone are weaker than a root build definition.
  if (!found.length && paths.some(path => !path.split('/').includes('node_modules') &&
    /(?:^|\/)(?:test\/.+|test|test-.+|.+[.-]test|.+_test)\.[cm]?js$/.test(path))) return 'node';
  if (found.length < 2) return found[0];
  const relevant = {
    maven: /(?:^pom\.xml$|\.java$)/,
    npm: /(?:^package(?:-lock)?\.json$|\.[cm]?[jt]sx?$)/,
    python: /(?:^pyproject\.toml$|\.py$)/,
  };
  const matches = found.filter(runner => runner !== 'node' && focus.some(path => relevant[runner].test(path)));
  return matches.length === 1 ? matches[0] : undefined;
}
