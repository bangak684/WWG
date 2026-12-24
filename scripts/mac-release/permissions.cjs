const { chmodSync, lstatSync, readdirSync } = require('node:fs')
const { join } = require('node:path')

// ShipIt removes group/other write bits. Match it before any nested signing.
// https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/README.md#server-support
function prepare(path) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) return
  if (stat.mode & 0o022) {
    if (stat.isFile() && stat.nlink > 1) throw Error('공유된 파일의 권한은 변경할 수 없습니다. ' + path)
    chmodSync(path, (stat.mode & 0o7777) & ~0o022)
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) prepare(join(path, name))
  }
}

module.exports = ({ electronPlatformName, appOutDir }) => {
  if (electronPlatformName === 'darwin') prepare(join(appOutDir, 'WWG.app'))
}
