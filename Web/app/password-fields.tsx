"use client";

import { useState } from "react";

export function PasswordFields({ password, confirmation, onPassword, onConfirmation, disabled = false }: {
  password: string; confirmation: string;
  onPassword: (value: string) => void; onConfirmation: (value: string) => void; disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return <>
    <label>Password<input required type={visible ? "text" : "password"} minLength={8} maxLength={128}
      autoComplete="new-password" value={password} disabled={disabled} onChange={(e) => onPassword(e.target.value)}/></label>
    <label>Confirm password<input required type={visible ? "text" : "password"} minLength={8} maxLength={128}
      autoComplete="new-password" value={confirmation} disabled={disabled} onChange={(e) => onConfirmation(e.target.value)}/></label>
    <label className="consent-row wide"><input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)}/>Show password while entering</label>
  </>;
}
