import { useState } from 'react';
import { userError, type Send } from '../../../shared/model';

/** 正常入口以 false 表示已报告失败；其他调用方抛出的错误也必须转为可读提示。 */
export function useTemplateRequest(send: Send) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run: Send = async (request) => {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      return await send(request);
    } catch (err) {
      setError(userError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
