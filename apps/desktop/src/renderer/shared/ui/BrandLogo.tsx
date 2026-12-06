import { Film01Icon } from '@hugeicons/core-free-icons';
import { Icon } from './Icon';
import s from './BrandLogo.module.css';
export function BrandLogo() {
  return (
    <span className={s.brand}>
      <span className={s.brandMark}>
        <Icon icon={Film01Icon} size={20} />
      </span>
      Linetest
    </span>
  );
}
