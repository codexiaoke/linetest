import { expect, it } from 'vitest';
import {
  ChatMessageSchema,
  DesktopRequestSchema,
  UserRequestCardSchema,
  VideoToolSchemas,
} from '../src/index.js';

const { input, output } = VideoToolSchemas.ask_user;
const base = { kind: 'user_request', requestId: 'req', status: 'pending', reason: '请补充素材' };
const ids = Array.from({ length: 12 }, (_, i) => 'asset-' + i);

it.each([
  { type: 'pick_files', accept: ['video', 'image', 'audio'], multiple: true },
  { type: 'transcribe_consent', assetIds: ids },
  { type: 'record_voice', script: '读'.repeat(2000) },
])('工具和请求卡均校验 $type 的分支与说明长度', (request) => {
  const { type, ...fields } = request;
  const tool = { kind: type, ...fields };
  for (const reason of ['好', '选'.repeat(200)]) {
    expect(input.parse({ ...tool, reason })).toEqual({ ...tool, reason });
    const card = { ...base, reason, request };
    const msg = { id: 'm', role: 'agent', items: [card] };
    expect(ChatMessageSchema.parse(msg)).toEqual(msg);
  }
  for (const reason of ['', '  ', '录'.repeat(201)]) {
    expect(input.safeParse({ ...tool, reason }).success).toBe(false);
    expect(UserRequestCardSchema.safeParse({ ...base, request, reason }).success).toBe(false);
  }
  expect(input.parse({ ...tool, reason: '选素材', path: '/tmp/a' })).toEqual({
    ...tool,
    reason: '选素材',
  });
  expect(UserRequestCardSchema.safeParse({ ...base, request, status: 'answered' }).success).toBe(
    false,
  );
});

it('云端名单最多十二项且不能重复，选文件和录音参数可省略，拒绝无效格式和超长提词', () => {
  const reason = '确认';
  for (const fields of [
    { kind: 'transcribe_consent', assetIds: [] },
    { kind: 'transcribe_consent', assetIds: [...ids, 'overflow'] },
    { kind: 'transcribe_consent', assetIds: ['a', 'a'] },
    { kind: 'record_voice', script: '字'.repeat(2001) },
    { kind: 'pick_files', multiple: false, accept: ['model_3d'] },
    { kind: 'pick_files', multiple: true, accept: [] },
  ]) {
    const { kind, ...rest } = fields;
    expect(input.safeParse({ ...fields, reason }).success).toBe(false);
    expect(
      UserRequestCardSchema.safeParse({ ...base, request: { type: kind, ...rest } }).success,
    ).toBe(false);
  }
  for (const kind of ['pick_files', 'record_voice'])
    expect(input.parse({ kind, reason })).toEqual({ kind, reason });
  expect(output.parse({ requestId: 'req', status: 'pending' })).toEqual({
    requestId: 'req',
    status: 'pending',
  });
  expect(output.safeParse({ requestId: 'req', status: 'done' }).success).toBe(false);
  const old = { id: 'old', role: 'agent', items: [{ kind: 'text', text: '收到' }] };
  expect(ChatMessageSchema.parse(old)).toEqual(old);
});

it('请求卡响应不能夹带文件路径、批准名单，只有 recorded 携带 WAV', () => {
  const req = { type: 'user_request_response', requestId: 'req' };
  for (const action of ['pick', 'consent', 'decline']) {
    expect(DesktopRequestSchema.parse({ ...req, action })).toEqual({ ...req, action });
    for (const extra of [{ assetIds: ids }, { filePath: '/tmp/test' }, { wavBase64: 'aQ==' }])
      expect(DesktopRequestSchema.safeParse({ ...req, action, ...extra }).success).toBe(false);
  }
  expect(DesktopRequestSchema.safeParse({ ...req, action: 'recorded' }).success).toBe(false);
  const recorded = { ...req, action: 'recorded', wavBase64: 'aQ==' };
  expect(DesktopRequestSchema.parse(recorded)).toEqual(recorded);
});

it('表单剥离无关字段，仍校验问题唯一性和完整权限跳过回执', () => {
  const field = { id: 'style', label: '风格', options: ['写实', '插画'] };
  const form = { kind: 'form', reason: '选择风格', fields: [field] };
  expect(input.parse({ ...form, debug: true, fields: [{ ...field, noise: 1 }] })).toEqual(form);
  expect(input.safeParse({ ...form, fields: [field, field] }).success).toBe(false);
  const skipped = { skipped: true, mode: 'full_access', message: '已跳过' };
  expect(output.parse(skipped)).toEqual(skipped);
  expect(output.safeParse({ ...skipped, mode: 'approval' }).success).toBe(false);
});
