import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  callDirector,
  currentWork,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';

it('对话只按登记 ID 显示素材，不能传入本机路径或定位已移走的文件', async () => {
  const revealFileInExplorer = vi.fn(async () => {});
  await withMediaWork(
    async (host, _work, root) => {
      const filePath = join(root, '示例 原图.png');
      writeFileSync(filePath, '图片');
      await host.dispatch({ type: 'import_asset', filePath });
      const asset = currentWork(host).assets[0];
      if (!asset) throw new Error('缺少素材');
      const reveal = (assetId: string) => host.dispatch({ type: 'reveal_asset', assetId });
      await reveal(asset.id);
      expect(revealFileInExplorer).toHaveBeenCalledExactlyOnceWith(filePath);
      await expect(reveal(filePath)).rejects.toThrow();
      renameSync(filePath, join(root, '移走.png'));
      await expect(reveal(asset.id)).rejects.toThrow('素材文件不存在');
      expect(revealFileInExplorer).toHaveBeenCalledOnce();
    },
    { revealFileInExplorer },
  );
});

it('发给导演前广播外部素材与独立文稿，工具只读点名文稿，重复发送不增加登记也不落轨', async () => {
  await withMediaWork(async (host, work, root) => {
    const current = host['current'];
    if (!current) throw new Error('缺少作品');
    const image = join(root, '本地 原图.png');
    const script = join(root, '台词.md');
    const other = join(root, '未授权.md');
    writeFileSync(image, '图片');
    writeFileSync(script, '开场镜头');
    writeFileSync(other, '旁边的文件');
    const text = '请使用 "' + image + '"，台词在 `' + script + '`。';
    let latest = host.getSnapshot();
    const unsubscribe = host.subscribe((snapshot) => {
      latest = snapshot;
    });
    const prompt = vi.spyOn(current.acp, 'prompt').mockImplementation(async (body) => {
      expect(body).toBe(text);
      expect(latest.authorizedFolders).toMatchObject([
        { name: '台词.md', docCount: 1, mediaCount: 0 },
      ]);
      expect(latest.view).toMatchObject({
        status: 'base',
        work: { assets: [{ location: { kind: 'external', path: image }, licenseStatus: 'owned' }] },
      });
    });
    await host.dispatch({ type: 'send_prompt', text });
    await host.dispatch({ type: 'send_prompt', text });
    unsubscribe();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(latest.undoCount).toBe(1);
    expect(currentWork(host).tracks.flatMap((track) => track.clips)).toEqual([]);
    expect(readdirSync(join(work, 'assets')).sort()).toEqual(['captures', 'generated']);
    expect(readFileSync(image, 'utf8')).toBe('图片');
    const folderId = latest.authorizedFolders?.[0]?.id;
    const inventory = await callDirector(host, 'inspect_work', { includeAssets: true });
    const reference = join(work, 'assets/参考图');
    expect(inventory).toMatchObject({
      outline: {
        referenceFolder: { folderId: 'work_references', path: reference },
        inventory: {
          authorizedFolders: [
            { id: folderId, files: [{ path: '台词.md' }] },
            { id: 'work_references', files: [] },
          ],
        },
      },
    });
    // 只允许出现一次作品参考目录，其他本机路径仍须隐藏（含 Windows 转义分隔符）。
    expect(JSON.stringify(inventory).replace(JSON.stringify(reference), '')).not.toContain(
      JSON.stringify(root).slice(1, -1),
    );
    expect(
      await callDirector(host, 'inspect_media', { folderId, relativePath: '台词.md' }),
    ).toMatchObject({ documentText: '开场镜头' });
    await expect(
      callDirector(host, 'inspect_media', { folderId, relativePath: '未授权.md' }),
    ).rejects.toThrow();
    await host.dispatch({ type: 'remove_authorized_folder', folderId });
    await expect(
      callDirector(host, 'inspect_media', { folderId, relativePath: '台词.md' }),
    ).rejects.toThrow();
  });
});

it('插话先放行目录和登记点名媒体，已授权目录的媒体经导演导入仍为自有', async () => {
  await withMediaWork(async (host, _, root) => {
    const current = host['current'];
    if (!current) throw new Error('缺少作品');
    const folder = join(root, '实拍 片段');
    const file = join(root, '单张.png');
    mkdirSync(folder);
    writeFileSync(join(folder, '镜头.png'), 'folder');
    writeFileSync(file, 'single');
    const text = '补充素材：' + folder + '，以及 ' + file;
    const steer = vi.fn(async () => {
      expect(host.getSnapshot().authorizedFolders).toMatchObject([
        { name: '实拍 片段', mediaCount: 1 },
      ]);
      expect(currentWork(host).assets).toMatchObject([{ location: { path: file } }]);
    });
    current.acp.steer = steer;
    await expect(host.dispatch({ type: 'steer_prompt', text })).rejects.toThrow('没有可插话的回合');
    expect(host.getSnapshot().authorizedFolders).toEqual([]);
    expect(currentWork(host).assets).toEqual([]);
    current.editor.log.setPrompting(true);
    await host.dispatch({ type: 'steer_prompt', text });
    current.editor.log.setPrompting(false);
    expect(steer).toHaveBeenCalledWith(text);
    const folderId = host.getSnapshot().authorizedFolders?.[0]?.id;
    await callDirector(host, 'inspect_media', {
      importFrom: { source: 'local', folderId, relativePath: '镜头.png' },
    });
    expect(currentWork(host).assets.map((asset) => asset.licenseStatus)).toEqual([
      'owned',
      'owned',
    ]);
    expect(currentWork(host).tracks.flatMap((track) => track.clips)).toEqual([]);
  });
});

it('无法授权的路径不阻断发送，导演、历史消息和附件中的路径不会触发授权', async () => {
  await withMediaWork(async (host, _, root) => {
    const current = host['current'];
    if (!current) throw new Error('缺少作品');
    const image = join(root, '忽略.png');
    const link = join(root, '别名.png');
    writeFileSync(image, '图片');
    fixtureLink(image, link);
    current.editor.log.add('system', { kind: 'text', text: image });
    const prompt = vi.spyOn(current.acp, 'prompt').mockResolvedValue(undefined);
    const text = [
      link,
      join(root, '不存在.mov'),
      '~/.linetest/config.json',
      root + '/../不可用',
    ].join('\n');
    const attachments = [{ kind: 'document', name: '稿件', text: image }];
    await host.dispatch({ type: 'send_prompt', text, attachments });
    expect(prompt).toHaveBeenCalledWith(text, { attachments });
    expect(currentWork(host).assets).toEqual([]);
    expect(host.getSnapshot().authorizedFolders).toEqual([]);
  });
});

it('多个原件依次登记，等待期间被改成软链的下一项不再导入', async () => {
  await withMediaWork(async (host, _, root) => {
    const current = host['current'];
    if (!current) throw new Error('缺少作品');
    const first = join(root, '首张.png');
    const next = join(root, '下一张.png');
    const hidden = join(root, '.隐藏.png');
    writeFileSync(first, '首张');
    writeFileSync(next, '下一张');
    writeFileSync(hidden, '不应导入');
    let replaced = false;
    const unsubscribe = host.subscribe(({ view }) => {
      if (replaced || view.status !== 'base' || !view.work.assets.length) return;
      renameSync(next, join(root, '已移走.png'));
      fixtureLink(hidden, next);
      replaced = true;
    });
    const prompt = vi.spyOn(current.acp, 'prompt').mockResolvedValue(undefined);
    await host.dispatch({ type: 'send_prompt', text: first + '\n' + next });
    unsubscribe();
    expect(replaced).toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(currentWork(host).assets).toMatchObject([{ location: { path: first } }]);
  });
});
