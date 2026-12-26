import {useEffect, useRef, type ReactNode} from 'react';
import {Link} from 'react-router';
import {FileText, Search, Sparkles, X, type LucideIcon} from 'lucide-react';

export type Icon = LucideIcon;

export const panel = 'rounded-xl border border-line bg-white shadow-[0_2px_4px_#11182705]';
export const field = 'min-h-11 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-muted';

export const tint: Record<string, string> = {
  purple: 'bg-[#eeecff] text-[#4b3dd2]',
  blue: 'bg-[#eaf1ff] text-[#2458bd]',
  green: 'bg-[#e8f8f0] text-[#137451]',
  amber: 'bg-[#fff3dc] text-[#8c510b]',
  red: 'bg-[#ffeded] text-[#b32634]',
  gray: 'bg-[#f0f2f7] text-[#536078]',
  info: 'bg-[#eaf1ff] text-[#2458bd]',
};

export const categories = ['HR Policies', 'Finance', 'Legal', 'IT & Security', 'Operations', 'General'];
export const fmtNumber = (n: number) => n.toLocaleString('en-US');
export const fmtRate = (n: number, total: number) => (total ? ((100 * n) / total).toFixed(1) : '0.0');
export const dateLabel = (
  date: string,
  options: Intl.DateTimeFormatOptions = {month: 'short', day: 'numeric', year: 'numeric'},
) => new Date(date).toLocaleDateString('en-US', options);

export function initials(name: string): string {
  const parts = (name || 'U').trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return parts[0].slice(0, 2).toUpperCase();
}

export function Button({
  children,
  onClick,
  to,
  primary = false,
  className = '',
  type = 'button',
  disabled = false,
}: {
  children: ReactNode;
  onClick?: () => void;
  to?: string;
  primary?: boolean;
  className?: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
}) {
  const cls = `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition ${
    primary ? 'border-brand bg-brand text-white hover:bg-[#4338ca]' : 'border-line bg-white text-ink hover:bg-slate-50'
  } ${className}`;
  return to ? (
    <Link to={to} className={cls}>
      {children}
    </Link>
  ) : (
    <button type={type} disabled={disabled} onClick={onClick} className={cls}>
      {children}
    </button>
  );
}

export function IconButton({
  icon: Glyph,
  label,
  onClick,
  pressed = false,
}: {
  icon: Icon;
  label: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed || undefined}
      onClick={onClick}
      className={`grid size-11 shrink-0 place-items-center rounded-lg ${
        pressed ? 'bg-indigo-100 text-brand' : 'text-muted hover:bg-slate-100 hover:text-ink'
      }`}
    >
      <Glyph size={18} />
    </button>
  );
}

export function Tile({icon: Glyph, color = 'purple', className = ''}: {icon: Icon; color?: string; className?: string}) {
  return (
    <span className={`inline-grid size-10 shrink-0 place-items-center rounded-[10px] ${tint[color] || tint.purple} ${className}`}>
      <Glyph size={19} strokeWidth={1.9} />
    </span>
  );
}

export function Badge({children, color = 'gray', dot = true}: {children: ReactNode; color?: string; dot?: boolean}) {
  return (
    <span
      className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${
        tint[color] || tint.gray
      }`}
    >
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function Status({value}: {value: string}) {
  const green = ['Indexed', 'Verified', 'Completed', 'Active', 'approved', 'Accepted'];
  const amber = [
    'Uploaded',
    'Processing',
    'Extracting text',
    'Chunking',
    'Generating embeddings',
    'Indexing',
    'Needs Review',
    'Uploading',
    'Pending',
    'pending',
  ];
  const red = ['Failed', 'Rejected', 'rejected', 'Suspended', 'Revoked', 'Expired'];
  const color = green.includes(value) ? 'green' : amber.includes(value) ? 'amber' : red.includes(value) ? 'red' : 'gray';
  return <Badge color={color}>{value}</Badge>;
}

export function Progress({value, color = 'bg-brand', label = 'Progress'}: {value: number; color?: string; label?: string}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-[#eeeff6]"
    >
      <div className={`h-full rounded-full transition-[width] ${color}`} style={{width: `${Math.min(100, value)}%`}} />
    </div>
  );
}

export function Stat({
  label,
  value,
  icon,
  color,
  children,
  to,
}: {
  label: string;
  value: ReactNode;
  icon: Icon;
  color: string;
  children?: ReactNode;
  to?: string;
}) {
  const content = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-muted">{label}</span>
        <Tile icon={icon} color={color} />
      </div>
      <p className="mt-1 text-[29px] leading-tight font-bold tracking-[-.05em]">{value}</p>
      {children && <div className="mt-3 text-sm text-muted">{children}</div>}
    </>
  );
  return to ? (
    <Link to={to} className={`${panel} block min-w-0 p-4.5 transition hover:border-indigo-300 hover:shadow-md`}>
      {content}
    </Link>
  ) : (
    <div className={`${panel} min-w-0 p-4.5`}>{content}</div>
  );
}

export function PageHead({title, subtitle, children}: {title: string; subtitle: string; children?: ReactNode}) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-[28px] font-bold tracking-[-.045em] sm:text-[32px]">{title}</h1>
        <p className="mt-1 text-muted">{subtitle}</p>
      </div>
      {children}
    </header>
  );
}

export function CardHead({title, subtitle, children}: {title: string; subtitle?: string; children?: ReactNode}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="text-[17px] font-bold tracking-[-.025em]">{title}</h2>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

export function Empty({
  icon: Glyph = Search,
  title,
  detail,
  children,
}: {
  icon?: Icon;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-3 px-5 py-12 text-center">
      <Tile icon={Glyph} />
      <h3 className="font-semibold">{title}</h3>
      <p className="max-w-sm text-muted">{detail}</p>
      {children}
    </div>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`${field} w-full sm:w-auto`}>
      {options.map((o) => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}

export function SearchBox({label, value, onChange}: {label: string; value: string; onChange: (value: string) => void}) {
  return (
    <label className="relative block min-w-0 flex-1">
      <Search size={17} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        className={`${field} pl-9`}
      />
    </label>
  );
}

export function Brand() {
  return (
    <div className="flex items-center gap-3">
      <span className="relative grid size-10 shrink-0 place-items-center rounded-[11px] bg-brand text-white shadow-[0_6px_16px_#4f46e568]">
        <FileText size={22} />
        <Sparkles size={13} className="absolute top-1.5 right-1.5 bg-brand" />
      </span>
      <div>
        <p className="text-[17px] leading-tight font-bold tracking-tight text-white">DocuMind AI</p>
        <p className="mt-1 text-[14px] leading-tight text-slate-300">Enterprise Intelligence</p>
      </div>
    </div>
  );
}

export function Avatar({name = 'User'}: {name?: string}) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#e9e6ff] text-sm font-bold text-[#4938bb]">
      {initials(name)}
    </span>
  );
}

export function Overlay({
  title,
  close,
  children,
  drawer = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    const prev = document.activeElement as HTMLElement | null;
    el?.showModal();
    return () => {
      el?.close();
      prev?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className={`fixed max-h-[100dvh] overflow-auto bg-white p-0 text-ink backdrop:bg-[#15162c77] ${
        drawer ? 'inset-y-0 right-0 left-auto m-0 h-dvh w-full max-w-[490px]' : 'inset-0 m-auto w-[calc(100%-2rem)] max-w-[650px] rounded-2xl'
      }`}
    >
      <div>
        <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-white px-5 py-2">
          <h2 className="font-bold">{title}</h2>
          <IconButton icon={X} label="Close dialog" onClick={close} />
        </header>
        <div className="p-5">{children}</div>
      </div>
    </dialog>
  );
}

export function Toggle({label, checked, onChange, disabled = false}: {label: string; checked: boolean; onChange: () => void; disabled?: boolean}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 text-left hover:bg-slate-50"
    >
      <span className="font-medium">{label}</span>
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border ${
          checked ? 'border-brand bg-brand' : 'border-slate-400 bg-slate-300'
        }`}
      >
        <span
          className={`size-4 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-[22px]' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}
