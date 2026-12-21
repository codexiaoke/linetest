import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { addAuthorizedFolder } from '../../domains/work/index.js';
import { mcpApproval, mcpOptions, modeFixture, outlineCall } from './acp-test-harness.js';

const search = { server: 'linetest', tool: 'search_media_library', arguments: { query: '开场' } };
const once = { card: false, reply: 'reply:allow_once' };
const denied = { card: false, reply: 'reply:cancel' };

async function localMediaFixture() {
  const f = modeFixture('other');
  const library = join(f.config.configDir, '库');
  mkdirSync(library);
  writeFileSync(join(library, '开场.png'), '首帧');
  f.config.write({
    ...f.config.read(),
    plugins: { local_media_library: { enabled: true, settings: { libraryDir: library } } },
  });
  const host = f.start();
  await host.dispatch(f.create);
  const dir = join(f.config.configDir, '授权目录');
  mkdirSync(dir);
  writeFileSync(join(dir, '镜头.png'), '镜头');
  const { id: folderId } = addAuthorizedFolder(f.create.directory, dir);
  const local = { source: 'local', folderId, relativePath: '镜头.png' };
  const inspect = (importFrom: object) => ({
    server: 'linetest',
    tool: 'inspect_media',
    arguments: { importFrom },
  });
  const approve = (options: Parameters<typeof mcpApproval>[2]) =>
    mcpApproval(host, f.calls, options);
  return { local, inspect, approve, host };
}

it('外部 ACP 逐项审批本机检索和本地导入均只允许一次，兼容同轮仅上报 ID', async () => {
  const { local, inspect, approve, host } = await localMediaFixture();
  for (const rawInput of [
    search,
    inspect(local),
    inspect({ ...local, folderId: 'local_media_library', relativePath: '开场.png' }),
  ]) {
    expect(await approve({ updates: [], rawInput })).toMatchObject(once);
    expect(await approve({ updates: [{ ...outlineCall, rawInput }] })).toMatchObject(once);
    expect(await approve({ updates: [], rawInput, options: mcpOptions.slice(1) })).toMatchObject(
      denied,
    );
  }
  expect(await approve({ updates: [] })).toMatchObject(once);
  await host.dispatch({ type: 'remove_authorized_folder', folderId: local.folderId });
  expect(await approve({ updates: [], rawInput: inspect(local) })).toMatchObject(once);
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: 'local_media_library',
    enabled: false,
    settings: {},
  });
  expect(await approve({ updates: [], rawInput: search })).toMatchObject(once);
});

it('权限路由不按标题、服务或参数判断工具可用性，执行仍由工具桥校验', async () => {
  const { local, inspect, approve } = await localMediaFixture();
  const generate = inspect({ source: 'generate', prompt: '开场' });
  const allowed = inspect(local);
  for (const rawInput of [
    generate,
    inspect([local]),
    inspect([local, { source: 'generate', prompt: '片头' }]),
    inspect({ source: 'batch', items: [local] }),
    inspect({ source: 'plugin', itemId: '图', pluginId: 'other' }),
    inspect({ ...local, relativePath: '../镜头.png' }),
    inspect({ ...local, relativePath: '.ssh/私密.png' }),
    { ...allowed, arguments: { importFrom: local, retryAnalysis: true } },
    { ...allowed, command: 'touch a.txt' },
    { ...search, server: 'other' },
    { ...search, tool: 'edit_timeline' },
    { ...search, tool: 'ask_user', arguments: { kind: 'transcribe_consent' } },
  ]) {
    expect(
      await approve({ updates: [], rawInput, title: 'linetest: search_media_library' }),
    ).toMatchObject(once);
  }
  expect(
    await approve({ updates: [{ ...outlineCall, rawInput: generate }], rawInput: allowed }),
  ).toMatchObject(once);
  expect(
    await approve({ updates: [{ ...outlineCall, rawInput: allowed }], rawInput: generate }),
  ).toMatchObject(once);
  expect(
    await approve({
      updates: [],
      kind: 'edit',
      rawInput: { ...allowed, path: '.linetest/config.json' },
    }),
  ).toMatchObject({ card: false, reply: 'reply:cancel' });
});
