import { useState, useRef } from 'react';
import type {
  WorkbenchSnapshot,
  PreflightComputeInfo,
  SpeechProfileSummary,
} from '@linetest/contracts';
import { Add01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';
import {
  DeleteSpeechProfileDialog,
  SpeechProfileEmptyState,
} from './speech/SpeechProfileEmptyState';
import { useSpeechProfilePreview } from './speech/useSpeechProfilePreview';
import { LocalModelLibrarySection } from './speech/local-models/LocalModelLibrarySection';
import { ProviderKeyReuseBar } from './speech/ProviderKeyReuseBar';
import { SpeechProfileCard } from './SpeechProfileCard';
import { SpeechProfileForm } from './SpeechProfileForm';

type ProfileAction = { type: 'new'; modelId?: string } | { type: 'edit' | 'delete'; id: string };

function SpeechProfileList({
  profiles,
  activeProfileId,
  preview,
  busy,
  onNew,
  onEdit,
  onDelete,
  onMakeDefault,
}: {
  profiles: readonly SpeechProfileSummary[];
  activeProfileId: string | null;
  preview: ReturnType<typeof useSpeechProfilePreview>;
  busy: boolean;
  onNew: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onMakeDefault: (id: string) => void;
}) {
  const defaultProfile = profiles.find((profile) => profile.id === activeProfileId);
  return (
    <>
      <div className={s.summaryRow}>
        <div className={f.sectionMeta}>
          <strong>配音配置</strong> ·{' '}
          {defaultProfile ? `当前默认：${defaultProfile.name}` : `共 ${profiles.length} 个配音`}
        </div>
        <Button size="md" variant="primary" disabled={busy} onClick={onNew}>
          <Icon icon={Add01Icon} size={15} />
          添加配音
        </Button>
      </div>
      {profiles.map((profile) => (
        <SpeechProfileCard
          key={profile.id}
          profile={profile}
          isDefault={profile.id === activeProfileId}
          preview={preview}
          busy={busy}
          onEdit={() => onEdit(profile.id)}
          onDelete={() => onDelete(profile.id)}
          onMakeDefault={() => onMakeDefault(profile.id)}
        />
      ))}
    </>
  );
}

function SpeechProfileModals({
  action,
  models,
  selected,
  busy,
  send,
  close,
  onConfirmDelete,
}: {
  models: WorkbenchSnapshot['localModels']['installed'];
  action: ProfileAction | undefined;
  selected: SpeechProfileSummary | undefined;
  busy: boolean;
  send: Send;
  close: () => void;
  onConfirmDelete: (id: string) => void;
}) {
  if (action?.type === 'new' || (action?.type === 'edit' && selected)) {
    return (
      <SpeechProfileForm
        key={selected?.id ?? action.type}
        profile={selected}
        models={models}
        initialModelId={action.type === 'new' ? action.modelId : undefined}
        send={send}
        close={close}
      />
    );
  }
  if (action?.type === 'delete' && selected) {
    return (
      <DeleteSpeechProfileDialog
        profileName={selected.name}
        busy={busy}
        onCancel={close}
        onConfirm={() => onConfirmDelete(selected.id)}
      />
    );
  }
  return null;
}

/** 配音列表页，统一管理云端服务和本地克隆语音。 */
export function SpeechProfileSettings({
  profiles,
  activeProfileId,
  migrationWarning,
  localModels,
  preflightCompute,
  builtinProviders,
  send,
}: {
  profiles: readonly SpeechProfileSummary[];
  activeProfileId: string | null;
  localModels: WorkbenchSnapshot['localModels'];
  preflightCompute: PreflightComputeInfo | undefined;
  builtinProviders: WorkbenchSnapshot['builtinProviders'];
  migrationWarning?: string | undefined;
  send: Send;
}) {
  const library = useRef<HTMLDivElement>(null);
  const models = localModels.installed.filter(
    (model) =>
      model.capability === 'tts' && model.verified && model.architecture !== 'qwen3_tts_mlx',
  );
  const [action, setAction] = useState<ProfileAction>();
  const [busy, setBusy] = useState(false);
  const preview = useSpeechProfilePreview();
  const selected =
    action && action.type !== 'new'
      ? profiles.find((profile) => profile.id === action.id)
      : undefined;
  const close = () => setAction(undefined);

  async function updateProfile(
    type: 'delete_speech_profile' | 'set_active_speech_profile',
    profileId: string,
  ) {
    if (busy) return;
    setBusy(true);
    try {
      if (await send({ type, profileId })) {
        if (type === 'delete_speech_profile' && preview.state?.profileId === profileId) {
          preview.stop();
        }
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  function selectModel(modelId: string) {
    const existing = profiles.find(
      (p) => p.driver === 'local_model' && p.enabled && p.configured && p.localModelId === modelId,
    );
    if (existing) void updateProfile('set_active_speech_profile', existing.id);
    else setAction({ type: 'new', modelId });
  }

  return (
    <div className={s.stack}>
      <ProviderKeyReuseBar providers={builtinProviders} target="tts" send={send} disabled={busy} />
      {migrationWarning && (
        <div role="alert" className={f.migrationWarning}>
          <strong>旧版配音配置迁移提示</strong>
          {migrationWarning}
        </div>
      )}
      {profiles.length === 0 && (
        <SpeechProfileEmptyState
          busy={busy}
          onConfigureCloud={() => setAction({ type: 'new' })}
          onConfigureLocal={() => library.current?.scrollIntoView({ block: 'start' })}
        />
      )}

      <div ref={library}>
        <LocalModelLibrarySection
          capability="tts"
          localModels={localModels}
          preflightCompute={preflightCompute}
          currentId={profiles.find((p) => p.id === activeProfileId)?.localModelId}
          disabled={busy}
          onUse={selectModel}
          send={send}
        />
      </div>
      {profiles.length > 0 && (
        <SpeechProfileList
          profiles={profiles}
          activeProfileId={activeProfileId}
          preview={preview}
          busy={busy}
          onNew={() => setAction({ type: 'new' })}
          onEdit={(id) => setAction({ type: 'edit', id })}
          onDelete={(id) => setAction({ type: 'delete', id })}
          onMakeDefault={(id) => void updateProfile('set_active_speech_profile', id)}
        />
      )}
      <SpeechProfileModals
        models={models}
        action={action}
        selected={selected}
        busy={busy}
        send={send}
        close={close}
        onConfirmDelete={(id) => void updateProfile('delete_speech_profile', id)}
      />
    </div>
  );
}
