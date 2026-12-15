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
import type { AcpHostManager } from './acp-host.js';
import type { AssetAnalysisService } from './asset-analysis-service.js';
import { MEDIA_EXTENSIONS, mediaMime } from './asset-ingest.js';
import { redactBuiltinText } from './builtin-director-redaction.js';
import type { WorkEditor } from './work-editor.js';
import { saveRecordedVoiceAsset } from './work-inserts.js';

type FileRequest = Extract<UserRequestCard['request'], { type: 'pick_files' }>;
type Response = Extract<DesktopRequest, { type: 'user_request_response' }>;
interface RequestHost {
  editor: WorkEditor;
  analysis: AssetAnalysisService;
  acp: AcpHostManager;
  pickingRequests: Set<string>;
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
  input: VideoToolInput<'request_from_user'>,
  key?: string,
) {
  let request: UserRequestCard['request'];
  switch (input.kind) {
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
  host.editor.log.appendUserRequest({
    ...receipt,
    kind: 'user_request',
    request,
    reason: redactBuiltinText(input.reason, key),
  });
  return receipt;
}

const declineText = {
  pick_files: '这次先不选素材。',
  transcribe_consent: '先不上传云端识别。',
  record_voice: '这次先不录。',
  form: '这次先跳过表单确认，按默认方案继续吧。',
};

/** 以会话记录为准，重复响应不执行副作用。只有选文件会等待系统对话框，期间锁住同一张卡。 */
export async function respondToUserRequest(
  host: RequestHost,
  config: SpeechRecognitionSummary,
  response: Response,
  choose: typeof chooseRequestFiles,
  importFiles: (paths: string[]) => Promise<string[]>,
) {
  const { editor, analysis, acp, pickingRequests } = host;
  const { requestId, action } = response;
  const { card } = editor.log.userRequest(requestId);
  if (card.status !== 'pending' || pickingRequests.has(requestId)) return;
  const { request } = card;
  let text: string;
  let resultAssetIds: string[] = [];
  let resultAnswers: Record<string, string[]> | undefined;
  if (action === 'decline') {
    text = declineText[request.type];
  } else if (action === 'pick' && request.type === 'pick_files') {
    pickingRequests.add(requestId);
    try {
      const paths = await choose({
        properties: request.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [
          {
            name: '素材',
            extensions: MEDIA_EXTENSIONS.filter((ext) => accepts(request, 'a.' + ext)),
          },
        ],
      });
      if (!paths.length) return;
      if ((!request.multiple && paths.length > 1) || !paths.every((path) => accepts(request, path)))
        throw new Error('请选择符合请求的素材');
      resultAssetIds = await importFiles(paths);
    } finally {
      pickingRequests.delete(requestId);
    }
    text = `选好了 ${resultAssetIds.length} 个素材。`;
    if (resultAssetIds.length > MAX_PROMPT_REFERENCES) text += '其余的素材可以在作品素材里查看。';
  } else if (action === 'consent' && request.type === 'transcribe_consent') {
    checkConsent(host, config, request.assetIds);
    for (const id of request.assetIds) analysis.transcribe(id);
    resultAssetIds = request.assetIds;
    text = `同意把这 ${resultAssetIds.length} 个素材的音轨发到云端识别。`;
  } else if (action === 'recorded' && request.type === 'record_voice') {
    const { assetId, durationTicks } = saveRecordedVoiceAsset(editor, response.wavBase64);
    resultAssetIds = [assetId];
    text = `录好了，时长 ${(durationTicks / TICKS_PER_SECOND).toFixed(1)} 秒。`;
  } else if (action === 'submit_form' && request.type === 'form') {
    const validated: Record<string, string[]> = {};
    const summaryParts: string[] = [];
    for (const field of request.fields) {
      const raw = response.answers[field.id] ?? [];
      const unique = [...new Set(raw)].filter((v) => field.options.includes(v));
      if (!field.multi && unique.length > 1) {
        throw new Error(`字段「${field.label}」为单选，不能同时提交多项`);
      }
      if (unique.length > 0) {
        validated[field.id] = unique;
        summaryParts.push(`${field.label}：${unique.join('、')}`);
      }
    }
    if (response.pickFiles && request.accept?.length) {
      const fileSpec: FileRequest = {
        type: 'pick_files',
        accept: request.accept,
        multiple: request.multiple ?? true,
      };
      pickingRequests.add(requestId);
      try {
        const paths = await choose({
          properties: fileSpec.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
          filters: [
            {
              name: '素材',
              extensions: MEDIA_EXTENSIONS.filter((ext) => accepts(fileSpec, 'a.' + ext)),
            },
          ],
        });
        if (paths.length) {
          if (
            (!fileSpec.multiple && paths.length > 1) ||
            !paths.every((path) => accepts(fileSpec, path))
          )
            throw new Error('请选择符合请求的素材');
          resultAssetIds = await importFiles(paths);
        }
      } finally {
        pickingRequests.delete(requestId);
      }
    }
    resultAnswers = validated;
    const baseText =
      summaryParts.length > 0 ? `已确认：${summaryParts.join('；')}。` : '已确认默认设置。';
    text =
      resultAssetIds.length > 0
        ? `${baseText}并选好了 ${resultAssetIds.length} 个素材。`
        : baseText;
  } else {
    throw new Error('操作与请求卡不匹配');
  }

  // 选文件期间同一消息可能收到新文本或其他卡的回答，不能用旧快照覆盖它们。
  const { message, card: latest } = editor.log.userRequest(requestId);
  const settled: UserRequestCard =
    action === 'decline'
      ? { ...latest, status: 'declined' }
      : {
          ...latest,
          status: 'done',
          resultAssetIds,
          ...(resultAnswers ? { resultAnswers } : {}),
        };
  editor.log.replace({
    ...message,
    items: message.items.map((item) => (item === latest ? settled : item)),
  });
  acp.replyToUserRequest(
    text,
    resultAssetIds.slice(0, MAX_PROMPT_REFERENCES).map((assetId) => ({ kind: 'asset', assetId })),
  );
}
