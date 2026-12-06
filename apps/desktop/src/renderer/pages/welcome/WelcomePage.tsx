import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model/workbench-view';
import { BrandLogo, ThemeSwitcher, CreateWorkForm, Icon } from '../../shared/ui';
import { FolderOpenIcon } from '@hugeicons/core-free-icons';
import { AgentPanel } from '../../features/agent';
import s from './WelcomePage.module.css';
/** 作品空态提供打开、新建和全局设置入口，并保留宿主的智能体面板。 */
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
          <p>打开一个作品，从上次的镜头继续。</p>
          <button onClick={() => void send({ type: 'open_work' })}>
            <Icon icon={FolderOpenIcon} />
            打开已有作品目录
          </button>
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
