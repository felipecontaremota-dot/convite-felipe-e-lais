import { useEffect, useRef, useState, type ReactNode } from "react";
import { AdminModal } from "./AdminModal";
import { useFxToast } from "./FxToastProvider";
export function GuestModal({
  title,
  children,
  onShow,
  reminder = false,
  footer,
  onClose,
  closeOnOutside = false,
  animationType,
  dismissible = true,
  captureKeyboard = false,
}: {
  title: string;
  onShow?: () => void;
  reminder?: boolean;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  children: ReactNode | ((close: () => void) => ReactNode);
  onClose: () => void;
  closeOnOutside?: boolean;
  dismissible?: boolean;
  captureKeyboard?: boolean;
  animationType?: "none" | "fade" | "slide";
}) {
  const { reducedMotion } = useFxToast();
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lock = useRef(false);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const close = () => {
    if (lock.current || !dismissible) return;
    lock.current = true;
    setClosing(true);
    timer.current = setTimeout(onClose, reducedMotion ? 0 : 180);
  };
  return (
    <AdminModal
      title={title}
      onShow={onShow}
      reminder={reminder}
      // eslint-disable-next-line react-hooks/refs -- Binds the shared close handler to footer events, without invoking it.
      footer={typeof footer === "function" ? footer(close) : footer}
      premium
      dismissible={dismissible}
      captureKeyboard={captureKeyboard}
      animationType={animationType}
      closing={closing}
      closeOnOutside={closeOnOutside}
      onClose={close}
    >
      {/* eslint-disable-next-line react-hooks/refs -- This render callback only binds close to event handlers; it never invokes it during render. */}
      {typeof children === "function" ? children(close) : children}
    </AdminModal>
  );
}
