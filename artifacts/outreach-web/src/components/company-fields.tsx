type Props = {
  prefix: string;
  name: string;
  domain: string;
  onName: (value: string) => void;
  onDomain: (value: string) => void;
  disabled?: boolean;
};

export function CompanyFields({ prefix, name, domain, onName, onDomain, disabled }: Props) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2 rounded-lg border border-border bg-secondary/30 p-3">
      <legend className="px-1 text-xs font-medium">Company details (optional)</legend>
      <p className="text-xs text-muted-foreground">For Live lookup, enter the hiring company if the posting does not identify it. A website/domain is more precise than a name. Your entries override automatic detection.</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor={`${prefix}-company-name`} className="text-xs font-medium">Company name</label>
          <input id={`${prefix}-company-name`} data-testid={`${prefix}-company-name`} value={name} onChange={e => onName(e.target.value)}
            placeholder="e.g. Acme" maxLength={200}
            className="mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-sm" />
        </div>
        <div className="min-w-0">
          <label htmlFor={`${prefix}-company-domain`} className="text-xs font-medium">Company website or domain</label>
          <input id={`${prefix}-company-domain`} data-testid={`${prefix}-company-domain`} value={domain} onChange={e => onDomain(e.target.value)}
            placeholder="e.g. acme.com" maxLength={2048}
            className="mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-sm" />
        </div>
      </div>
    </fieldset>
  );
}
