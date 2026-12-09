import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const outPath = resolve(ROOT, process.argv[2] || 'dist/DriveStoryViewer-Team.zip');
const stageDir = join(ROOT, '.tmp-team-stage');
const pkgRoot = join(stageDir, 'DriveStoryViewer');

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(pkgRoot, { recursive: true });
mkdirSync(resolve(outPath, '..'), { recursive: true });

cpSync(join(ROOT, 'extension'), join(pkgRoot, 'extension'), { recursive: true });
cpSync(join(ROOT, 'cap-nhat.bat'), join(pkgRoot, 'Cap-nhat.bat'));
cpSync(join(ROOT, 'HUONG-DAN.txt'), join(pkgRoot, 'HUONG-DAN.txt'));

if (existsSync(outPath)) {
  rmSync(outPath, { force: true });
}

const pyScript = `
import os, sys, zipfile
src_root, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
    for dirpath, _, filenames in os.walk(src_root):
        for fn in sorted(filenames):
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, src_root).replace('\\\\', '/')
            zf.write(full, rel)
`;

const pyBin = process.platform === 'win32' ? 'python' : 'python3';
execFileSync(pyBin, ['-c', pyScript, stageDir, outPath], { stdio: 'inherit' });
rmSync(stageDir, { recursive: true, force: true });

console.log(`Built team package: ${outPath}`);
