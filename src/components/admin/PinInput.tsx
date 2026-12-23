"use client";

// One PIN box: digits only, hidden, with the keypad a phone shows for numbers. It never stores or logs anything.
interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  length: number;
  className?: string;
  disabled?: boolean;
  autoComplete?: "current-password" | "new-password" | "off";
}

export function PinInput({ id, value, onChange, length, className, disabled, autoComplete = "off" }: Props) {
  return (
    <input
      id={id}
      className={className}
      type="password"
      inputMode="numeric"
      pattern="[0-9]*"
      maxLength={length}
      autoComplete={autoComplete}
      autoCorrect="off"
      spellCheck={false}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, length))}
    />
  );
}
