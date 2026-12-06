import { BrandLogo, Button, CreateWorkForm, Icon, ThemeSwitcher } from '../../shared/ui';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import {
  FolderOpenIcon,
  Film01Icon,
  Cancel01Icon,
  Settings02Icon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';

import s from './WelcomePage.module.css';

/** 首页列出宿主保存的最近作品，移除记录只发送列表操作。 */
export function WelcomePage({
  snapshot,
  send,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  openSettings: () => void;
}) {
  return (
    <div className={s.welcome}>
      <header>
        <BrandLogo />
        <div className={s.actions}>
          <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
          <Button iconOnly aria-label="设置" title="设置" onClick={openSettings}>
            <Icon icon={Settings02Icon} />
          </Button>
        </div>
      </header>
      <div className={s.body}>
        <section className={s.library}>
          <div className={s.hero}>
            <div className={s.frames} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            <h1>作品工作台</h1>
          </div>
          <section className={s.recents} aria-label="已有作品">
            <h2>已有作品</h2>
            {snapshot.recentWorks.length ? (
              <ul>
                {snapshot.recentWorks.map((item) => (
                  <li key={item.path}>
                    <Button
                      className={s.recentOpen}
                      title={item.path}
                      onClick={() => void send({ type: 'open_work', directory: item.path })}
                    >
                      <span className={s.tile}>
                        <Icon icon={Film01Icon} />
                      </span>
                      <span className={s.filename}>
                        <strong>{item.title}</strong>
                        <small>{item.path}</small>
                      </span>
                    </Button>
                    <Button
                      className={s.remove}
                      iconOnly
                      aria-label={'从列表移除 ' + item.title}
                      title="从最近列表移除（保留磁盘文件）"
                      onClick={() => void send({ type: 'remove_recent_work', path: item.path })}
                    >
                      <Icon icon={Cancel01Icon} size={13} />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>暂无最近打开的作品</p>
            )}
            <Button variant="subtle" onClick={() => void send({ type: 'open_work' })}>
              <Icon icon={FolderOpenIcon} />
              打开已有作品目录
            </Button>
          </section>
        </section>
        <section className={s.create}>
          <h2>
            <Icon icon={PlusSignIcon} />
            新建作品
          </h2>
          <CreateWorkForm send={send} />
        </section>
      </div>
    </div>
  );
}
