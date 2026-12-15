import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { LocalModelCapability, LocalModelSpeakerPreset } from '@linetest/contracts';
import type { AsrSettings, TtsSettings } from '../local-runtime/index.js';
import { LOCAL_MODEL_CATALOG } from './recommended-catalog.js';

/** 仅供主进程读取。导入目录内的脚本只记录位置，绝不能据此执行用户代码。 */
export interface MlxSettings {
  architecture: 'qwen3_tts_mlx';
  variant: 'base' | 'custom_voice';
  directory: string;
  voiceFiles: string[];
  serverPath?: string;
}

export interface DetectedLocalModel {
  directory: string;
  capability: LocalModelCapability;
  settings: AsrSettings | TtsSettings | MlxSettings;
  speakers: LocalModelSpeakerPreset[];
  supportsCloning: boolean;
  name: string;
}

function checked(path: string, directory = false) {
  const stat = lstatSync(path);
  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || !stat.size || stat.nlink !== 1) ||
    realpathSync.native(path) !== path
  )
    throw new Error('模型目录包含链接、空文件或无效文件');
  return path;
}

function readConfig(path: string) {
  if (lstatSync(checked(path)).size > 1024 ** 2) throw new Error('模型配置文件过大');
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return data;
}

function inventory(directory: string) {
  const names = readdirSync(checked(directory, true)).sort();
  const files = (pattern: RegExp) =>
    names.filter((name) => pattern.test(name)).map((name) => checked(join(directory, name)));
  const folder = (name: string) =>
    names.includes(name) ? checked(join(directory, name), true) : undefined;
  return { directory, names, files, folder };
}
type Inventory = ReturnType<typeof inventory>;

function mlxMetadata(directory: string) {
  const voiceFiles: string[] = [];
  let serverPath: string | undefined;
  const parent = dirname(directory);
  const roots = [directory, parent];
  if (basename(parent) === 'runtime') roots.push(dirname(parent));
  for (const root of roots) {
    const voices = join(root, 'voices');
    const server = join(root, 'tts_mcp_server.py');
    if (lstatSync(voices, { throwIfNoEntry: false })?.isDirectory())
      voiceFiles.push(...inventory(voices).files(/\.wav$/i));
    if (!serverPath && lstatSync(server, { throwIfNoEntry: false })?.isFile())
      serverPath = checked(server);
  }
  return { voiceFiles, ...(serverPath && { serverPath }) };
}

const configSchema = z.object({
  model_type: z.string().optional(),
  tts_model_type: z.string().optional(),
  talker_config: z.object({ spk_id: z.record(z.string(), z.number()).optional() }).optional(),
});

function mlxModel(inv: Inventory): DetectedLocalModel | undefined {
  const [config] = inv.files(/^config\.json$/);
  if (!config || !inv.files(/\.safetensors$/).length || !inv.folder('speech_tokenizer')) return;
  const data = configSchema.parse(readConfig(config));
  if (data.model_type && !/qwen3[_-]?tts/i.test(data.model_type)) return;
  const type = (data.tts_model_type ?? basename(inv.directory)).toLowerCase().replace(/[-_]/g, '');
  if (type !== 'base' && type !== 'customvoice') return;
  const variant = type === 'base' ? 'base' : 'custom_voice';
  const speakers = Object.keys(data.talker_config?.spk_id ?? {})
    .filter((id) => /^[a-z\d_-]{1,64}$/i.test(id))
    .map((id) => ({ id, label: id }));
  return {
    directory: inv.directory,
    capability: 'tts',
    name: 'Qwen3-TTS MLX ' + (variant === 'base' ? 'Base' : 'CustomVoice'),
    settings: {
      architecture: 'qwen3_tts_mlx',
      variant,
      directory: inv.directory,
      ...mlxMetadata(inv.directory),
    },
    supportsCloning: variant === 'base',
    speakers,
  };
}

// 工作器将词典和规则路径按英文逗号拆开，路径本身含逗号会改变授权边界。
function joined(paths: string[]) {
  if (paths.some((path) => path.includes(',')))
    throw new Error('词典与规则文件路径不能包含英文逗号');
  return paths.join(',');
}

function ttsSettings(
  inv: Inventory,
  files: Inventory['files'],
  tokens: string,
): TtsSettings | undefined {
  const [voices] = inv.files(/^voices\.bin$/i);
  const [vocoder] = files(/^(vocos|vocoder).*\.onnx$/i);
  const [encoder] = inv.files(/^encoder.*\.onnx$/i);
  const [decoder] = inv.files(/^decoder.*\.onnx$/i);
  const [model] = inv.files(
    voices ? /^(?!vocos|vocoder|silero|punct).*\.onnx$/i : /^model.*\.onnx$/i,
  );
  const dictDir = inv.folder('dict');
  const ruleFsts = joined(inv.files(/\.fst$/i));
  const lexicon = joined(files(/^lexicon.*\.txt$/i));
  const common = {
    tokens,
    ...(dictDir && { dictDir }),
    ...(ruleFsts && { ruleFsts }),
    ...(lexicon && { lexicon }),
  };
  if (voices && model) return { ...common, architecture: 'kokoro', model, voices };
  if (encoder && decoder && vocoder)
    return { ...common, architecture: 'zipvoice', encoder, decoder, vocoder };
  if (model && vocoder) return { ...common, architecture: 'matcha', model, vocoder };
  if (model && /vits/i.test(basename(inv.directory)))
    return { ...common, architecture: 'vits', model };
}

function asrSettings(
  inv: Inventory,
  files: Inventory['files'],
  tokens: string,
): AsrSettings | undefined {
  const models = inv.files(/^(model|sense[-_]?voice|paraformer).*\.onnx$/i);
  const model = models.find((path) => /int8/i.test(basename(path))) ?? models[0];
  if (!model) return;
  const [config] = inv.files(/^(config|metadata)\.json$/i);
  const hint = [
    basename(inv.directory),
    basename(model),
    config && JSON.stringify(readConfig(config)),
  ].join(' ');
  const sense = /sense[-_ ]?voice/i.test(hint);
  const para = /paraformer/i.test(hint);
  if (sense === para) return;
  const [vadModel] = files(/^silero_vad.*\.onnx$/i);
  const [punctModel] = files(/^(?:.*punct|ct[-_]transformer).*\.onnx$/i);
  return {
    architecture: sense ? 'sensevoice' : 'paraformer',
    tokens,
    model,
    ...(vadModel && { vadModel }),
    ...(punctModel && { punctModel }),
  };
}

function detectAt(inv: Inventory, outer?: Inventory): DetectedLocalModel | undefined {
  const [tokens] = inv.files(/^tokens\.txt$/i);
  if (!tokens) return mlxModel(inv);
  const files = (pattern: RegExp) => [...inv.files(pattern), ...(outer?.files(pattern) ?? [])];
  const tts = ttsSettings(inv, files, tokens);
  const settings = tts ?? asrSettings(inv, files, tokens);
  if (!settings) return;
  const preset = LOCAL_MODEL_CATALOG.find((entry) => entry.architecture === settings.architecture);
  return {
    directory: inv.directory,
    capability: tts ? 'tts' : 'asr',
    settings,
    name: preset?.name ?? 'VITS',
    speakers: preset?.speakers ?? [],
    supportsCloning: settings.architecture === 'zipvoice',
  };
}

function candidates(inv: Inventory) {
  const runtime = inv.folder('runtime');
  const base = runtime ? inventory(runtime) : inv;
  const variants = ['custom-voice', 'base'].filter((name) => base.names.includes(name));
  if (variants.length) return variants.map((name) => inventory(join(base.directory, name)));
  const folders = inv.names.filter(
    (name) => !name.startsWith('.') && lstatSync(join(inv.directory, name)).isDirectory(),
  );
  const [single] = folders;
  return folders.length === 1 && single ? [inventory(join(inv.directory, single))] : [];
}

/** 只读识别直接目录和一层解包目录。若父目录同时包含两种 MLX 变体，分别返回两份独立登记信息。 */
export function detectLocalModels(directory: string, capabilityHint?: LocalModelCapability) {
  if (!isAbsolute(directory)) throw new Error('请选择绝对路径的本地模型目录');
  const inv = inventory(realpathSync.native(directory));
  const direct = detectAt(inv);
  const matches = direct ? [direct] : candidates(inv).map((child) => detectAt(child, inv));
  const models = matches.filter((item): item is DetectedLocalModel =>
    Boolean(item && (!capabilityHint || item.capability === capabilityHint)),
  );
  if (!models.length) throw new Error('未找到匹配的完整本地模型，请检查模型类型和目录');
  return models;
}

/** 运行时只接受唯一匹配的模型，不能在推理时悄悄换用另一个变体。 */
export function detectLocalModel(directory: string, capabilityHint?: LocalModelCapability) {
  const models = detectLocalModels(directory, capabilityHint);
  const [model] = models;
  if (!model || models.length !== 1) throw new Error('请选择具体的模型子目录');
  return model;
}
