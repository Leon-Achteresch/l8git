const fs = require('node:fs');
const path = require('node:path');

const MOBILE_NAMESPACE = /^(agent.*|backendErrors|common|errors|time)$/;

const isMobileNamespace = (name) => MOBILE_NAMESPACE.test(name);

function writeMobileLocale(sourceFile, targetFile) {
  const locale = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  const picked = Object.fromEntries(
    Object.entries(locale).filter(([name]) => isMobileNamespace(name))
  );
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, JSON.stringify(picked));
  return targetFile;
}

module.exports = { isMobileNamespace, writeMobileLocale };
