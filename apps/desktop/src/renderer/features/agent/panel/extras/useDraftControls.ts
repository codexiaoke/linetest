import { useRef, useState } from 'react';
import type { InlineModel } from '../../collaboration/names';
import type { VoiceNoteTarget } from '@linetest/contracts';
import type { ComposerCommandTrigger } from '../../composer/composer-skills';
import type { InlineSkillInputHandle } from '../../composer/InlineSkillInput';

export function useDraftControls() {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [batchAccepting, setBatchAccepting] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [skillGalleryOpen, setSkillGalleryOpen] = useState(false);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [commandTrigger, setCommandTrigger] = useState<ComposerCommandTrigger | null>(null);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [voiceNote, setVoiceNote] = useState<VoiceNoteTarget>();
  const [model, setModel] = useState<InlineModel>();
  const composerInputRef = useRef<InlineSkillInputHandle>(null);
  const permissionButtonRef = useRef<HTMLButtonElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const hasVoiceDraftRef = useRef(false);
  return {
    draft,
    setDraft,
    model,
    setModel,
    sending,
    setSending,
    batchAccepting,
    setBatchAccepting,
    plusOpen,
    setPlusOpen,
    skillGalleryOpen,
    setSkillGalleryOpen,
    selectedSkillIds,
    setSelectedSkillIds,
    commandTrigger,
    setCommandTrigger,
    paletteIndex,
    setPaletteIndex,
    voiceNote,
    setVoiceNote,
    composerInputRef,
    permissionButtonRef,
    plusWrapRef,
    hasVoiceDraftRef,
  };
}

export type DraftControls = ReturnType<typeof useDraftControls>;
