import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPES, type AccountType } from "../lib/accountTypes";

/** A picker of Account Types (ADR-0019, #54), each by its name, in ACCOUNT_TYPES order. */
export default function AccountTypeSelect({
  value,
  onChange,
  disabled,
  label = "Account Type",
}: {
  value: AccountType;
  onChange: (type: AccountType) => void;
  disabled?: boolean;
  /** Its accessible name. */
  label?: string;
}) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as AccountType)}>
      {ACCOUNT_TYPES.map((t) => (
        <option key={t} value={t}>
          {ACCOUNT_TYPE_LABELS[t]}
        </option>
      ))}
    </select>
  );
}
