import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model/workbench-view';
import { BrandLogo, ThemeSwitcher, CreateWorkForm, Icon } from '../../shared/ui';
import { FolderOpenIcon } from '@hugeicons/core-free-icons';
import { AgentPanel } from '../../features/agent';
import s from './WelcomePage.module.css';

/** 作品空态首页：展示已有最近作品列表，并提供打开目录、新建作品与全局设置入口。 */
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
          <button onClick={openSettings}>设置</button>
        </div>
      </header>
      <section className={s.welcomeBody}>
        <div className={s.openWork}>
          <div className={s.filmMark} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <h1>作品工作台</h1>
          <p>继续编辑已有作品，或打开本机作品目录。</p>
          <button onClick={() => void send({ type: 'open_work' })}>
            <Icon icon={FolderOpenIcon} />
            打开已有作品目录
          </button>
          <section className={s.recentWorks} aria-label="已有作品">
            <h2>已有作品</h2>
            {snapshot.recentWorks.length ? (
              <ul className={s.recentList}>
                {snapshot.recentWorks.map((item) => (
                  <li key={item.path} className={s.recentItem}>
                    <button
                      type="button"
                      className={s.recentOpen}
                      title={item.path}
                      onClick={() => void send({ type: 'open_work', directory: item.path })}
                    >
                      <strong>{item.title}</strong>
                      <small>{item.path}</small>
                    </button>
                    <button
                      type="button"
                      className={s.recentRemove}
                      aria-label={'从列表移除 ' + item.title}
                      title="从最近列表移除（不删除磁盘文件）"
                      onClick={() => void send({ type: 'remove_recent_work', path: item.path })}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={s.recentEmpty}>暂无最近打开的作品，可新建作品或从磁盘打开已有目录。</p>
            )}
          </section>
        </div>
        <div className={s.createWork}>
          <h2>新建作品</h2>
          <CreateWorkForm send={send} />
        </div>
      </section>
      <AgentPanel
        snapshot={snapshot}
        send={send}
        clip={undefined}
        selection={undefined}
        clearSelection={() => {}}
        frame={0}
      />
    </div>
  );
}
