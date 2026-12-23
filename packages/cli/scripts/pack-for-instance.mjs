/**
 * Puts the command line and the skill where the server serves them, at
 * /cli/open-artifact.tgz and /cli/SKILL.md. Runs after the web app is built,
 * because that build empties the folder.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(cli, '../server/public/cli');
const run = (command, args) => execFileSync(command, args, { cwd: cli, encoding: 'utf8', shell: process.platform === 'win32' });

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
run('pnpm', ['build']);
const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', out]));
renameSync(join(out, packed.filename), join(out, 'open-artifact.tgz'));
copyFileSync(join(cli, '../../skill/SKILL.md'), join(out, 'SKILL.md'));
process.stdout.write(`packed the command line, ${packed.files.length} files\n`);
