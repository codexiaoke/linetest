import { useMemo, useState } from 'react';
import { Badge, BrandLogo, Button, Icon, TextField, ThemeSwitcher } from '../../shared/ui';
import type { AspectRatio, WorkbenchSnapshot } from '@linetest/contracts';
import { Cancel01Icon, Film01Icon, PlusSignIcon, Settings02Icon } from '@hugeicons/core-free-icons';
import { CourseEpisodeBar, RecentCourses } from '../../features/course';
import type { Send } from '../../shared/model';

import { WelcomeLaunch } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

function compactPath(fullPath: string): string {
  return fullPath.replace(/^\/Users\/[^/]+/, '~');
}

function formatRelativeTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return undefined;
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return diffMin + ' 分钟前';
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return diffHour + ' 小时前';
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 7) return diffDay + ' 天前';
  const d = new Date(ts);
  return d.getMonth() + 1 + '月' + d.getDate() + '日';
}

function WorkCoverArt({ aspectRatio }: { aspectRatio: AspectRatio | undefined }) {
  const portrait = aspectRatio === '9:16';
  return (
    <div className={s.coverStage} data-portrait={portrait || undefined} aria-hidden="true">
      <div className={s.stageFrame}>
        <span className={s.stageBar} />
        <span className={s.stageBlock} />
      </div>
      <div className={s.stageTimeline}>
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

/** 首页工程库同时提供作品与课程入口；课程尚未打开课节时展示总览。 */
export function WelcomePage({
  snapshot,
  send,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  openSettings: () => void;
}) {
  const [createWork, setCreateWork] = useState(false);
  const [query, setQuery] = useState('');
  const course = snapshot.course;

  const filteredWorks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snapshot.recentWorks;
    return snapshot.recentWorks.filter(
      (item) => item.title.toLowerCase().includes(q) || item.path.toLowerCase().includes(q),
    );
  }, [query, snapshot.recentWorks]);

  return (
    <div className={s.welcome}>
      <header className={s.header}>
        <BrandLogo />
        <div className={s.headerActions}>
          <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
          <Button iconOnly aria-label="设置" title="设置" onClick={openSettings}>
            <Icon icon={Settings02Icon} />
          </Button>
        </div>
      </header>
      <div className={s.scroll}>
        <div className={s.container}>
          {course ? (
            <CourseEpisodeBar key={course.courseDirectory} course={course} send={send} overview />
          ) : (
            <>
              <WelcomeLaunch send={send} createWork={createWork} onCreateWork={setCreateWork} />
              <RecentCourses courses={snapshot.recentCourses} send={send} />
              <section className={s.library} aria-label="已有作品">
                <div className={s.libraryHead}>
                  <div className={s.libraryTitle}>
                    <h2>最近作品</h2>
                    {snapshot.recentWorks.length > 0 && (
                      <Badge>{snapshot.recentWorks.length}</Badge>
                    )}
                  </div>
                  {snapshot.recentWorks.length > 0 && (
                    <div className={s.searchBox}>
                      <TextField
                        aria-label="搜索最近作品"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="搜索作品名或路径…"
                      />
                    </div>
                  )}
                </div>

                {filteredWorks.length > 0 ? (
                  <ul className={s.grid}>
                    {filteredWorks.map((item) => {
                      const when = formatRelativeTime(item.updatedAt);
                      return (
                        <li key={item.path} className={s.card}>
                          <Button
                            className={s.cardOpen}
                            title={item.path}
                            onClick={() => void send({ type: 'open_work', directory: item.path })}
                          >
                            <div className={s.cover}>
                              <WorkCoverArt aspectRatio={item.aspectRatio} />
                              {item.aspectRatio && (
                                <span className={s.ratioTag}>{item.aspectRatio}</span>
                              )}
                            </div>
                            <div className={s.meta}>
                              <strong className={s.cardTitle}>{item.title}</strong>
                              <div className={s.cardSub}>
                                <span className={s.cardPath}>{compactPath(item.path)}</span>
                                {when && <span className={s.cardTime}>{when}</span>}
                              </div>
                            </div>
                          </Button>
                          <Button
                            className={s.remove}
                            iconOnly
                            aria-label={'从列表移除 ' + item.title}
                            title="从最近列表移除（保留磁盘文件）"
                            onClick={() =>
                              void send({ type: 'remove_recent_work', path: item.path })
                            }
                          >
                            <Icon icon={Cancel01Icon} size={12} />
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                ) : snapshot.recentWorks.length > 0 ? (
                  <div className={s.empty}>
                    <p>没有找到与「{query.trim()}」匹配的作品</p>
                    <Button variant="subtle" size="sm" onClick={() => setQuery('')}>
                      清空搜索
                    </Button>
                  </div>
                ) : (
                  <div className={s.empty}>
                    <span className={s.emptyIcon} aria-hidden="true">
                      <Icon icon={Film01Icon} size={22} />
                    </span>
                    <strong>暂无最近打开的作品</strong>
                    <p>新建一部作品或打开已有本地目录，即可进入多轨剪辑台。</p>
                    <Button variant="primary" size="sm" onClick={() => setCreateWork(true)}>
                      <Icon icon={PlusSignIcon} size={14} />
                      新建作品
                    </Button>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
