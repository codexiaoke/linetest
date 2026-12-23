import { randomUUID } from 'node:crypto';
import type { OpenDialogOptions } from 'electron';
import {
  MAX_PROMPT_REFERENCES,
  TICKS_PER_SECOND,
  type DesktopRequest,
  type SpeechRecognitionSummary,
  type UserRequestCard,
  type VideoToolInput,
} from '@linetest/contracts';
import type { DirectorRuntime } from '../runtime/index.js';
import type { AssetAnalysisService } from '../../domains/media/index.js';
import { MEDIA_EXTENSIONS, mediaMime } from '../../domains/media/index.js';
import { redactBuiltinText, type TextRedaction } from '../builtin/engine/redaction.js';
import type { WorkEditor } from '../../domains/work/index.js';
import { saveRecordedVoiceAsset } from '../../domains/work/index.js';

type FileRequest = Extract<UserRequestCard['request'], { type: 'pick_files' }>;
type FormRequest = Extract<UserRequestCard['request'], { type: 'form' }>;
type Response = Extract<DesktopRequest, { type: 'user_request_response' }>;

export interface RequestHost {
  editor: WorkEditor;
  analysis: AssetAnalysisService;
  acp: DirectorRuntime;
  pickingRequests: Set<string>;
}

/** 响应用户请求卡参数对象，与 workbench 层约定签名严格对齐。 */
export interface RespondToUserRequestInput {
  host: RequestHost;
  config: SpeechRecognitionSummary;
  response: Response;
  choose: typeof chooseRequestFiles;
  importFiles: (paths: string[]) => Promise<string[]>;
}

interface SettledResponseOutcome {
  text: string | undefined;
  resultAssetIds: string[];
  resultAnswers?: Record<string, string[]>;
}

/** 选择框只接受宿主支持且在卡片范围内的格式，路径不经过智能体或渲染进程。 */
export async function chooseRequestFiles(options: OpenDialogOptions) {
  const { dialog } = await import('electron');
  const result = await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

function accepts(request: FileRequest, path: string) {
  const mime = mediaMime(path);
  return request.accept.some((kind) => mime?.startsWith(kind + '/'));
}

/** 出卡与点击时分别校验整批素材，防止陈旧卡或已在转写的素材触发部分授权。 */
function checkConsent(
  { editor, analysis }: RequestHost,
  config: SpeechRecognitionSummary,
  assetIds: string[],
) {
  if (config.driver !== 'openai_plugin') throw new Error('当前识别在本机进行，不需要用户同意');
  if (!config.configured) throw new Error('请先配置云端语音识别服务');
  for (const id of assetIds) {
    if (!editor.repo.work.assets.some((asset) => asset.id === id))
      throw new Error('当前作品中不存在素材 ' + id);
    const state = analysis.status(id);
    if (state?.status !== 'done' || state.transcriptStatus !== 'awaiting_consent')
      throw new Error(
        '素材 ' +
          id +
          ' 当前未在等待云端识别同意，状态为 ' +
          (state?.transcriptStatus ?? state?.status ?? '未分析'),
      );
  }
}

/** 工具只记录意图并立即返回，原回合结束或连接断开都不使请求卡失效。 */
export function requestFromUser(
  host: RequestHost,
  config: SpeechRecognitionSummary,
  input: VideoToolInput<'ask_user'>,
  options: { redact?: TextRedaction; conversationId?: string | undefined } = {},
) {
  const key = options.redact;
  let request: UserRequestCard['request'];
  switch (input.kind) {
    case 'confirm':
      request = { type: input.kind, purpose: input.purpose };
      break;
    case 'pick_files':
      request = {
        type: input.kind,
        accept: input.accept ?? ['video', 'audio', 'image'],
        multiple: input.multiple ?? true,
      };
      break;
    case 'transcribe_consent':
      checkConsent(host, config, input.assetIds);
      request = { type: input.kind, assetIds: input.assetIds };
      break;
    case 'record_voice':
      request = {
        type: input.kind,
        ...(input.script !== undefined && { script: redactBuiltinText(input.script, key) }),
      };
      break;
    case 'form':
      request = {
        type: input.kind,
        fields: input.fields.map((field) => ({
          id: field.id,
          label: redactBuiltinText(field.label, key),
          options: field.options.map((opt) => redactBuiltinText(opt, key)),
          ...(field.multi ? { multi: true } : {}),
        })),
        ...(input.accept ? { accept: input.accept } : {}),
        ...(input.multiple !== undefined ? { multiple: input.multiple } : {}),
      };
      break;
  }
  const receipt = { requestId: randomUUID(), status: 'pending' as const };
  const card: UserRequestCard = {
    ...receipt,
    kind: 'user_request',
    request,
    reason: redactBuiltinText(input.reason, key),
  };
  if (options.conversationId)
    host.editor.log.appendConversationUserRequest(options.conversationId, card);
  else host.editor.log.appendUserRequest(card);
  return receipt;
}

const approvalText = { start: '开始制作吧。', polish: '可以，继续改。' };

const declineText = {
  // 谢绝开工或继续修改只结案，不为停止指令再启动模型回合。
  confirm: undefined,
  pick_files: '这次先不选素材。',
  transcribe_consent: '先不上传云端识别。',
  record_voice: '这次先不录。',
  form: '这次先跳过表单确认，按默认方案继续吧。',
};

async function pickAndImportFiles(
  requestId: string,
  fileSpec: FileRequest,
  input: Pick<RespondToUserRequestInput, 'host' | 'choose' | 'importFiles'>,
): Promise<string[] | undefined> {
  const { pickingRequests } = input.host;
  pickingRequests.add(requestId);
  try {
    const paths = await input.choose({
      properties: fileSpec.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [
        {
          name: '素材',
          extensions: MEDIA_EXTENSIONS.filter((ext) => accepts(fileSpec, 'a.' + ext)),
        },
      ],
    });
    if (!paths.length) return undefined;
    if ((!fileSpec.multiple && paths.length > 1) || !paths.every((p) => accepts(fileSpec, p))) {
      throw new Error('请选择符合请求的素材');
    }
    return await input.importFiles(paths);
  } finally {
    pickingRequests.delete(requestId);
  }
}

function validateFormAnswers(
  request: FormRequest,
  answers: Record<string, string[]>,
): { validated: Record<string, string[]>; summaryParts: string[] } {
  const validated: Record<string, string[]> = {};
  const summaryParts: string[] = [];
  for (const field of request.fields) {
    const raw = answers[field.id] ?? [];
    const unique = [...new Set(raw)].filter((v) => field.options.includes(v));
    if (!field.multi && unique.length > 1) {
      throw new Error(`字段「${field.label}」为单选，不能同时提交多项`);
    }
    if (unique.length > 0) {
      validated[field.id] = unique;
      summaryParts.push(`${field.label}：${unique.join('、')}`);
    }
  }
  return { validated, summaryParts };
}

async function resolveFormAction(
  request: FormRequest,
  response: Extract<Response, { action: 'submit_form' }>,
  input: RespondToUserRequestInput,
): Promise<SettledResponseOutcome> {
  const { validated, summaryParts } = validateFormAnswers(request, response.answers);
  let resultAssetIds: string[] = [];
  if (response.pickFiles && request.accept?.length) {
    const fileSpec: FileRequest = {
      type: 'pick_files',
      accept: request.accept,
      multiple: request.multiple ?? true,
    };
    resultAssetIds = (await pickAndImportFiles(response.requestId, fileSpec, input)) ?? [];
  }
  const baseText =
    summaryParts.length > 0 ? `已确认：${summaryParts.join('；')}。` : '已确认默认设置。';
  const text =
    resultAssetIds.length > 0 ? `${baseText}并选好了 ${resultAssetIds.length} 个素材。` : baseText;
  return { text, resultAssetIds, resultAnswers: validated };
}

async function resolveRequestOutcome(
  request: UserRequestCard['request'],
  input: RespondToUserRequestInput,
): Promise<SettledResponseOutcome | undefined> {
  const { host, config, response } = input;
  if (response.action === 'approve' && request.type === 'confirm') {
    return { text: approvalText[request.purpose], resultAssetIds: [] };
  }
  if (response.action === 'decline') {
    return { text: declineText[request.type], resultAssetIds: [] };
  }
  if (response.action === 'pick' && request.type === 'pick_files') {
    const assetIds = await pickAndImportFiles(response.requestId, request, input);
    if (!assetIds) return undefined;
    const suffix =
      assetIds.length > MAX_PROMPT_REFERENCES ? '其余的素材可以在作品素材里查看。' : '';
    return { text: `选好了 ${assetIds.length} 个素材。${suffix}`, resultAssetIds: assetIds };
  }
  if (response.action === 'consent' && request.type === 'transcribe_consent') {
    checkConsent(host, config, request.assetIds);
    for (const id of request.assetIds) host.analysis.transcribe(id);
    return {
      text: `同意把这 ${request.assetIds.length} 个素材的音轨发到云端识别。`,
      resultAssetIds: request.assetIds,
    };
  }
  if (response.action === 'recorded' && request.type === 'record_voice') {
    const { assetId, durationTicks } = saveRecordedVoiceAsset(host.editor, response.wavBase64);
    return {
      text: `录好了，时长 ${(durationTicks / TICKS_PER_SECOND).toFixed(1)} 秒。`,
      resultAssetIds: [assetId],
    };
  }
  if (response.action === 'submit_form' && request.type === 'form') {
    return resolveFormAction(request, response, input);
  }
  throw new Error('操作与请求卡不匹配');
}

/** 以会话记录为准，重复响应不执行副作用。只有选文件会等待系统对话框，期间锁住同一张卡。 */
export async function respondToUserRequest(input: RespondToUserRequestInput) {
  const { host, response } = input;
  const { editor, acp, pickingRequests } = host;
  const { requestId, action } = response;
  const { card } = editor.log.userRequest(requestId);
  if (card.status !== 'pending' || pickingRequests.has(requestId)) return;
  const outcome = await resolveRequestOutcome(card.request, input);
  if (!outcome) return;

  // 选文件期间同一消息可能收到新文本或其他卡的回答，不能用旧快照覆盖它们。
  const { message, card: latest } = editor.log.userRequest(requestId);
  if (latest.status !== 'pending') return;
  const settled: UserRequestCard =
    action === 'decline'
      ? { ...latest, status: 'declined' }
      : {
          ...latest,
          status: 'done',
          ...(action !== 'approve' && { resultAssetIds: outcome.resultAssetIds }),
          ...(outcome.resultAnswers ? { resultAnswers: outcome.resultAnswers } : {}),
        };
  editor.log.replace({
    ...message,
    items: message.items.map((item) => (item === latest ? settled : item)),
  });
  if (!outcome.text) return;
  acp.replyToUserRequest(
    outcome.text,
    outcome.resultAssetIds
      .slice(0, MAX_PROMPT_REFERENCES)
      .map((assetId) => ({ kind: 'asset', assetId })),
  );
}
