import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from './ui/Button';

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input readOnly aria-label={label} value={value} onFocus={(e) => e.target.select()}
        className="h-9 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface-2 px-3 font-mono text-xs text-ink" />
      <Button size="md" icon={copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        onClick={async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } }}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
