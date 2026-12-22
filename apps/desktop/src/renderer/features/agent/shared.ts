/** 深层设置和对话组件共用的渲染层入口，避免跨四层相对导入。 */
export {
  Badge,
  Button,
  Disclosure,
  FieldLabel,
  Icon,
  Select,
  Switch,
  TextField,
} from '../../shared/ui';
export { isMacPlatform, userError, type Send } from '../../shared/model';
