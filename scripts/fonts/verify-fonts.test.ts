import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('字体许可闸门拒绝缺字库、被替换的字库和许可声明', () => {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-font-test-'));
  const verify = () =>
    spawnSync(process.execPath, ['scripts/fonts/verify-fonts.mjs', dir], { encoding: 'utf8' });
  try {
    cpSync('apps/desktop/resources/fonts', dir, { recursive: true });
    expect(verify().status).toBe(0);
    const font = join(dir, 'inter.woff2');
    rmSync(font);
    expect(verify().stderr).toContain('ENOENT');
    writeFileSync(font, 'tampered');
    expect(verify().stderr).toContain('字体哈希不符');
    writeFileSync(join(dir, 'FONT_NOTICES.txt'), '');
    expect(verify().stderr).toContain('字体许可声明');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
