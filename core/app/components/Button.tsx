import './Button.css';
import {
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
  useOptimistic,
  useTransition,
} from 'react';
import { useFormStatus } from 'react-dom';

type ButtonSize = 'default' | 'icon' | 'lg' | 'sm';
type ButtonVariant = 'default' | 'destructive' | 'ghost' | 'link' | 'outline' | 'secondary';

/** Class names for a button of the given size and variant, plus any extra `className`. */
export const buttonVariants = ({
  className,
  size,
  variant,
}: { className?: string; size?: ButtonSize | null; variant?: ButtonVariant | null } = {}) =>
  [
    'codophon-button',
    `codophon-button-size-${size ?? 'default'}`,
    `codophon-button-${variant ?? 'default'}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  action?: () => Promise<unknown> | unknown;
  pendingPlaceholder?: ReactNode;
  size?: ButtonSize | null;
  variant?: ButtonVariant | null;
};

export function Button({
  action,
  children,
  className,
  disabled,
  onClick: initialOnClick,
  pendingPlaceholder = '…',
  size,
  type,
  variant,
  ...props
}: ButtonProps) {
  const [optimisticIsPending, setOptimisticIsPending] = useOptimistic(false);
  const [transitionIsPending, startTransition] = useTransition();
  const { pending: formIsPending } = useFormStatus();

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    initialOnClick?.(event);

    if (!action || event.defaultPrevented) {
      return;
    }

    event.preventDefault();
    startTransition(async () => {
      setOptimisticIsPending(true);
      await action();
    });
  };

  const isPending = transitionIsPending || optimisticIsPending || formIsPending;

  return (
    <button
      aria-busy={isPending || undefined}
      className={buttonVariants({ className, size, variant })}
      disabled={disabled || isPending || undefined}
      onClick={initialOnClick || action ? onClick : undefined}
      // Callers choose the type, as with a plain <button>.
      // oxlint-disable-next-line react/button-has-type
      type={type}
      {...props}
    >
      {isPending ? pendingPlaceholder : children}
    </button>
  );
}
