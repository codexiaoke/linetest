import type { ExportPreflight } from '@linetest/contracts';
import { userError } from '../../../shared/model';
import { Badge, Disclosure } from '../../../shared/ui';
import styles from '../ExportDialog.module.css';

/** 将预检问题转为 C 端可读说明，避免以 `[16:9 · F0]` 开头的排版提醒被通用异常清洗器吞掉。 */
function formatPreflightIssue(issue: ExportPreflight['issues'][number]): string {
  if (issue.category === 'outdated_template') {
    return issue.message.split('（')[0] ?? issue.message;
  }
  if (issue.category === 'custom_scene') {
    return '有画面暂时无法显示，请让导演检查后重新导出';
  }
  if (issue.category === 'layout') {
    const cleaned = issue.message
      .replace(/^\[(16:9|9:16)(?:\s*·\s*F\d+)?\]\s*/, (_, ratio: string) => `${ratio} 画面：`)
      .trim();
    return userError(cleaned, '部分画面存在排版重叠或溢出，可先回预览检查。');
  }
  return userError(issue.message, '请检查相关素材或设置后重试。');
}

function PreflightStatusBadge({
  checking,
  checkError,
  errorCount,
  warningCount,
}: {
  checking: boolean;
  checkError: string;
  errorCount: number;
  warningCount: number;
}) {
  if (checking) return <Badge>检查中…</Badge>;
  if (checkError) return <Badge tone="danger">检查失败</Badge>;
  if (errorCount > 0) return <Badge tone="danger">{errorCount} 项需要先处理</Badge>;
  if (warningCount > 0) return <Badge tone="warning">{warningCount} 项提醒（仍可导出）</Badge>;
  return <Badge tone="success">全部通过</Badge>;
}

/** 导出前检查状态与提醒列表（含落后模板非阻塞提醒与阻塞错误汇总）。 */
export function ExportPreflightSummary({
  preflight,
  checking,
  checkError,
  fallbackIssues = [],
}: {
  preflight?: ExportPreflight | undefined;
  checking: boolean;
  checkError: string;
  fallbackIssues?: ExportPreflight['issues'];
}) {
  const issues = preflight?.issues ?? (checking ? [] : fallbackIssues);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.length - errorCount;
  return (
    <section className={styles.preflight} aria-label="导出前检查">
      <div className={styles.preflightHead}>
        <span>导出前检查</span>
        <PreflightStatusBadge
          checking={checking}
          checkError={checkError}
          errorCount={errorCount}
          warningCount={warningCount}
        />
      </div>
      {checkError && <p className={styles.statusError}>{checkError}</p>}
      {issues.length > 0 && (
        <ul className={styles.issueList}>
          {issues.map((issue, idx) => (
            <li
              key={idx}
              data-severity={issue.severity}
              data-category={issue.category}
              data-disclosure={issue.fileNames ? '' : undefined}
            >
              {issue.fileNames ? (
                <Disclosure title={issue.message}>
                  {issue.fileNames.map((name, index) => (
                    <div key={index}>{name}</div>
                  ))}
                </Disclosure>
              ) : (
                formatPreflightIssue(issue)
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
