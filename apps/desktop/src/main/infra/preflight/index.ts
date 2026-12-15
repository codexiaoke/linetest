/** 体检层只提供本机硬件查询和调度原语，具体服务的探测由上层注入。 */
export { deriveHardwareTier, probeHardware } from './hardware-probe.js';
export {
  runEnvironmentPreflight,
  type PreflightDependencies,
  type PreflightOptions,
} from './preflight-runner.js';
