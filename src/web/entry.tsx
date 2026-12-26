const flags = new URLSearchParams(location.search);
if (flags.has('classic') || flags.has('team')) void import('./main');
else void import('./studio/app');
