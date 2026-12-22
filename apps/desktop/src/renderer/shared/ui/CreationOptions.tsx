import { useId, useState, type ReactNode } from 'react';
import { ArrowDown01Icon, FolderOpenIcon, Settings02Icon } from '@hugeicons/core-free-icons';
import type { AspectRatio } from '@linetest/contracts';
import { isMacPlatform } from '../model/platform';
import { FieldLabel, TextField } from './controls/Field';
import { Button } from './controls/Button';
import { Icon } from './primitives/Icon';
import { SegmentedControl } from './controls/SegmentedControl';
import s from './CreateWorkForm.module.css';

export type SaveLocation = { directory: string; pickManually: boolean };

function CreationAspect({
  value,
  change,
}: {
  value: AspectRatio;
  change: (aspect: AspectRatio) => void;
}) {
  return (
    <SegmentedControl<AspectRatio>
      label="新建作品画幅"
      value={value}
      onChange={change}
      options={[
        {
          value: '16:9',
          title: '横屏 · 16:9',
          label: (
            <>
              <span className={s.landscape} aria-hidden="true" />
              横屏
            </>
          ),
        },
        {
          value: '9:16',
          title: '竖屏 · 9:16',
          label: (
            <>
              <span className={s.portrait} aria-hidden="true" />
              竖屏
            </>
          ),
        },
      ]}
    />
  );
}

/** 更多设置只折叠控件，用户输入的名称和位置继续参与提交。 */
export function CreationOptions({
  aspect,
  setAspect,
  location,
  setLocation,
  projectsDirectory,
  children,
}: {
  aspect: AspectRatio;
  setAspect: (next: AspectRatio) => void;
  location: SaveLocation;
  setLocation: (next: SaveLocation) => void;
  projectsDirectory?: string | undefined;
  children: ReactNode;
}) {
  const hintId = useId();
  const [more, setMore] = useState(false);
  const { directory, pickManually } = location;
  return (
    <>
      <div className={s.options}>
        <CreationAspect value={aspect} change={setAspect} />
        {children}
        <Button className={s.settings} aria-expanded={more} onClick={() => setMore(!more)}>
          <Icon icon={Settings02Icon} size={15} />
          更多设置
          <Icon icon={ArrowDown01Icon} size={12} />
        </Button>
      </div>
      <div className={s.advanced} hidden={!more}>
        <FieldLabel>
          作品名称
          <TextField name="title" placeholder="留空时根据想法自动命名" />
        </FieldLabel>
        <FieldLabel>
          保存位置
          <TextField
            name="directory"
            aria-describedby={hintId}
            value={directory}
            placeholder={pickManually ? '创建时选择文件夹' : projectsDirectory || '默认作品库'}
            onChange={(event) => {
              setLocation({ directory: event.target.value, pickManually: false });
            }}
          />
        </FieldLabel>
        <span id={hintId} className={s.locationHint}>
          指定的文件夹为空或不存在时直接使用，已有内容时会按作品名新建子文件夹。
        </span>
        <Button
          onClick={() => {
            setLocation({ directory: '', pickManually: !pickManually });
          }}
        >
          {pickManually ? '改用默认作品库' : '创建时选择文件夹'}
        </Button>
      </div>
    </>
  );
}

export function CreationFooter({
  creating,
  prompt,
  location,
  projectsDirectory,
}: {
  creating: boolean;
  prompt: string;
  location: SaveLocation;
  projectsDirectory?: string | undefined;
}) {
  const { directory, pickManually } = location;
  const trimmedDir = directory.trim();
  return (
    <div className={s.footer}>
      <span title={trimmedDir || (!pickManually ? projectsDirectory : undefined)}>
        <Icon icon={FolderOpenIcon} size={15} />
        {pickManually ? '创建时选择文件夹' : trimmedDir ? '指定文件夹' : '默认作品库'}
      </span>
      <Button
        type="submit"
        variant="primary"
        size="md"
        disabled={creating}
        aria-keyshortcuts="Meta+Enter Control+Enter"
      >
        {creating
          ? '正在创建…'
          : pickManually
            ? '选择目录并创建'
            : prompt.trim()
              ? '开始创作'
              : '空白创建'}
        <kbd aria-hidden="true">{isMacPlatform() ? '⌘ ↵' : 'Ctrl ↵'}</kbd>
      </Button>
    </div>
  );
}
