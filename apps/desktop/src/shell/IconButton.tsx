import type { ComponentType } from 'react';
import type { LucideProps } from 'lucide-react';

export function IconButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  className = '',
}: {
  icon: ComponentType<LucideProps>;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
}
