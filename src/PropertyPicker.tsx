import { useState } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  Autocomplete,
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  DialogTrigger,
  Heading,
  Input,
  Menu,
  MenuItem,
  TextField,
  Tooltip,
  TooltipTrigger,
} from "react-aria-components";
import { parseDate } from "@internationalized/date";
import { CalendarDays, Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { dayAfter, daysUntilWeekday, formatDay, parseDay } from "./dates";
import { MenuPopover } from "./PanelPopover";
import "./property-picker.css";

export interface PropertyOption {
  id: string;
  label: string;
  detail?: string;
}

interface PropertyDisplay {
  compact?: boolean;
  shortcut: string;
}

export function ShortcutTooltip({
  label,
  shortcut,
  placement = "left",
  children,
}: {
  label: string;
  shortcut: string;
  placement?: "top" | "left";
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipTrigger
      delay={500}
      isOpen={open}
      onOpenChange={(next) =>
        setOpen(next && !!document.querySelector(`[data-shortcut="${shortcut}"]:hover`))
      }
    >
      {children}
      <Tooltip className="control-tooltip" offset={7} placement={placement}>
        {`${label} (${shortcut.toUpperCase()})`}
      </Tooltip>
    </TooltipTrigger>
  );
}

function PropertyPopover({
  label,
  value,
  prompt,
  icon: Icon,
  tone,
  compact,
  shortcut,
  children,
}: PropertyDisplay & {
  label: string;
  value: string | null;
  prompt: string;
  icon: LucideIcon;
  tone?: "danger";
  children: (close: () => void) => ReactNode;
}) {
  return (
    <DialogTrigger>
      <ShortcutTooltip label={label} shortcut={shortcut} placement={compact ? "top" : "left"}>
        <Button
          className={compact ? "property-chip" : "property-value"}
          data-shortcut={shortcut}
          aria-label={value ? `${label}: ${value}` : prompt}
          data-empty={!value || undefined}
          data-tone={tone}
        >
          <Icon size={compact ? 14 : 16} strokeWidth={1.6} aria-hidden="true" />
          <span>{value ?? prompt}</span>
        </Button>
      </ShortcutTooltip>
      <MenuPopover label={label}>{children}</MenuPopover>
    </DialogTrigger>
  );
}

function OptionList({
  label,
  placeholder,
  options,
  selected = [],
  empty,
  query,
  onQuery,
  onSelect,
}: {
  label: string;
  placeholder: string;
  options: PropertyOption[];
  selected?: string[];
  empty: string;
  query: string;
  onQuery: (query: string) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <Autocomplete inputValue={query} onInputChange={onQuery}>
      <TextField className="property-search" aria-label={placeholder} autoFocus>
        <Input placeholder={placeholder} />
      </TextField>
      <Menu
        className="menu"
        aria-label={label}
        items={options}
        dependencies={[selected]}
        onAction={(id) => onSelect(String(id))}
        renderEmptyState={() => <p className="property-none">{empty}</p>}
      >
        {(option) => (
          <MenuItem
            id={option.id}
            textValue={option.label}
            className="menu-item"
            shouldCloseOnSelect={false}
            aria-label={
              selected.includes(option.id) ? `${option.label}, selected` : undefined
            }
          >
            <span>{option.label}</span>
            {option.detail && <small>{option.detail}</small>}
            {selected.includes(option.id) && <Check size={15} aria-hidden="true" />}
          </MenuItem>
        )}
      </Menu>
    </Autocomplete>
  );
}

function ClearValue({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <Button className="menu-item property-clear" onPress={onClear}>
      <span>{label}</span>
      <X size={14} aria-hidden="true" />
    </Button>
  );
}

function matching(options: PropertyOption[], query: string): PropertyOption[] {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  return options.filter(({ label }) =>
    terms.every((term) => label.toLocaleLowerCase().includes(term)),
  );
}

export function ChoicePicker({
  label,
  value,
  prompt,
  placeholder,
  empty,
  icon,
  options,
  selected,
  multiple = false,
  create,
  clear,
  compact,
  shortcut,
  onChange,
}: PropertyDisplay & {
  label: string;
  value: string | null;
  prompt: string;
  placeholder: string;
  empty: string;
  icon: LucideIcon;
  options: PropertyOption[];
  selected: string[];
  multiple?: boolean;
  create?: (query: string) => PropertyOption | null;
  clear?: string;
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const found = matching(options, query);
  const created = query.trim() ? create?.(query.trim()) : null;
  const shown =
    created && !options.some((option) => option.id === created.id)
      ? [...found, created]
      : found;
  return (
    <PropertyPopover label={label} value={value} prompt={prompt} icon={icon} compact={compact} shortcut={shortcut}>
      {(close) => (
        <>
          <OptionList
            label={label}
            placeholder={placeholder}
            options={shown}
            selected={selected}
            empty={empty}
            query={query}
            onQuery={setQuery}
            onSelect={(id) => {
              setQuery("");
              if (multiple)
                onChange(
                  selected.includes(id)
                    ? selected.filter((candidate) => candidate !== id)
                    : [...selected, id],
                );
              else {
                onChange([id]);
                close();
              }
            }}
          />
          {clear && selected.length > 0 && (
            <ClearValue
              label={clear}
              onClear={() => {
                onChange([]);
                close();
              }}
            />
          )}
        </>
      )}
    </PropertyPopover>
  );
}

export function DayPicker({
  label,
  prompt,
  value,
  overdue,
  compact,
  shortcut,
  onChange,
}: PropertyDisplay & {
  label: string;
  prompt: string;
  value: string | null;
  overdue: boolean;
  onChange: (value: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const parsed = parseDay(query);
  const day = (name: string, id: string) => ({ id, label: name, detail: formatDay(id) });
  const weekday = parsed
    ? new Date(`${parsed}T12:00`).toLocaleDateString(undefined, { weekday: "long" })
    : "";
  const options = query.trim()
    ? parsed
      ? [day(weekday, parsed)]
      : []
    : [
        day("Today", dayAfter(0)),
        day("Tomorrow", dayAfter(1)),
        day("Next Monday", dayAfter(daysUntilWeekday(1))),
      ].filter((option, index, all) => all.findIndex(({ id }) => id === option.id) === index);
  return (
    <PropertyPopover
      label={label}
      value={value && (overdue && !compact ? `Overdue, ${formatDay(value)}` : formatDay(value))}
      compact={compact}
      shortcut={shortcut}
      prompt={prompt}
      icon={CalendarDays}
      tone={overdue ? "danger" : undefined}
    >
      {(close) => {
        const choose = (next: string | null) => {
          setQuery("");
          onChange(next);
          close();
        };
        return (
          <>
            <OptionList
              label={label}
              placeholder="Type a day, like fri or jan 5"
              options={options}
              empty="No day matches"
              query={query}
              onQuery={setQuery}
              onSelect={choose}
            />
            <Calendar
              key={parsed}
              className="property-calendar"
              aria-label={label}
              value={parsed || value ? parseDate(parsed ?? value!) : null}
              onChange={(next) => choose(next.toString())}
            >
              <header>
                <Heading />
                <Button slot="previous">
                  <ChevronLeft size={16} aria-hidden="true" />
                </Button>
                <Button slot="next">
                  <ChevronRight size={16} aria-hidden="true" />
                </Button>
              </header>
              <CalendarGrid weekdayStyle="narrow">
                {(date) => <CalendarCell date={date} />}
              </CalendarGrid>
            </Calendar>
            {value && <ClearValue label="Remove due date" onClear={() => choose(null)} />}
          </>
        );
      }}
    </PropertyPopover>
  );
}
