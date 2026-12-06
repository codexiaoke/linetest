import { createMediaClip, mediaTrackKind } from '@linetest/contracts';
import { command, timecode } from '../../shared/model';
import { Badge, Button } from '../../shared/ui';
import { primitives as ui } from '../../shared/styles';
import { addEffect, EFFECT_NAMES } from './clip-factory';
import { EffectPreviewIcon } from './PrimitivePreviewIcon';
import type { ResourcePanelProps } from './ResourcePanel';
import assetStyles from './AssetsTab.module.css';
import cardStyles from './ComponentsTab.module.css';

/** 音频抽屉集中管理背景音乐/音效素材、音量增益特效与自动闪避说明。 */
export function AudioTab({ view, clip, tick, send }: ResourcePanelProps) {
  const editable = view.status === 'base';
  const audioAssets = view.work.assets.filter((asset) => asset.kind === 'audio');
  const audioTrack = view.work.tracks.find((t) => t.kind === mediaTrackKind('audio'));
  const clipEditable = editable && Boolean(clip) && !clip?.locks.locked;
  return (
    <>
      <div className={assetStyles.toolbar}>
        <Button
          variant="primary"
          disabled={!editable}
          onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
        >
          导入音频
        </Button>
      </div>
      <div className={cardStyles.section}>
        <h3>背景音乐与音效</h3>
        {!audioAssets.length && (
          <p className={assetStyles.empty}>
            暂无已登记音频，导入背景音乐或音效后可在此一键插入音频轨。
          </p>
        )}
        {audioAssets.map((asset) => {
          const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
          return (
            <article className={ui.card} key={asset.id}>
              <div className={assetStyles.identity}>
                <Badge>音频</Badge>
                <strong title={asset.location.path}>{name}</strong>
              </div>
              {asset.durationTicks !== undefined && <Badge>{timecode(asset.durationTicks)}</Badge>}
              <Button
                size="xs"
                variant="subtle"
                disabled={!editable || !audioTrack}
                onClick={() =>
                  audioTrack &&
                  void send(
                    command({
                      type: 'add_clip',
                      trackId: audioTrack.id,
                      clip: createMediaClip(
                        asset,
                        name,
                        tick,
                        crypto.randomUUID(),
                        crypto.randomUUID(),
                      ),
                    }),
                  )
                }
              >
                插入时间轴
              </Button>
            </article>
          );
        })}
      </div>
      <div className={cardStyles.section}>
        <h3>音频处理</h3>
        <div className={cardStyles.guideCard} data-ready={clipEditable || undefined}>
          <strong>
            {clipEditable && clip
              ? '当前片段：' + (clip.title || clip.id)
              : clip?.locks.locked
                ? '当前片段已锁定'
                : '选中片段后可叠加音量增益'}
          </strong>
          <p>有配音人声出现时，背景音乐会自动闪避 −10 dB，预览与导出保持一致。</p>
        </div>
        <div className={cardStyles.library}>
          <Button
            className={cardStyles.primitive}
            data-kind="gain"
            disabled={!clipEditable}
            onClick={() => clip && void send(command(addEffect('gain', clip, crypto.randomUUID())))}
          >
            <span className={cardStyles.sample}>
              <EffectPreviewIcon kind="gain" />
            </span>
            <span className={cardStyles.label}>{EFFECT_NAMES.gain}（−3 dB）</span>
          </Button>
        </div>
      </div>
    </>
  );
}
