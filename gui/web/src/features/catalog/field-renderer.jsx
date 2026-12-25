import { Input } from "../../components/ui/input.jsx";
import {
  EnumSelect,
  Field,
  FreeText,
  MoneyInput,
  MultiSelectChips,
  NumberWithChips,
  PercentInput,
  SegmentedControl,
  SymbolChips,
  SymbolInput,
} from "./form-primitives.jsx";

export function FieldRenderer({ field, value, onChange }) {
  const setValue = (next) => onChange(field.name, next);

  switch (field.kind) {
    case "symbol":
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <SymbolInput
            value={value}
            onChange={setValue}
            placeholder={field.placeholder}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "symbols":
      return (
        <Field as="div" label={field.label} hint={field.helper} required={field.required}>
          <SymbolChips
            value={value || []}
            onChange={setValue}
            min={field.min}
            max={field.max}
            placeholder={field.placeholder}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "segmented":
      return (
        <Field as="div" label={field.label} hint={field.helper} required={field.required}>
          <SegmentedControl
            value={value}
            onChange={setValue}
            options={field.options}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "select":
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <EnumSelect
            value={value}
            onChange={setValue}
            options={field.options}
            placeholder={field.placeholder}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "number-chips":
      return (
        <Field as="div" label={field.label} hint={field.helper} required={field.required}>
          <NumberWithChips
            value={value}
            onChange={setValue}
            presets={field.presets ?? []}
            suffix={field.suffix}
            min={field.min}
            max={field.max}
            step={field.step}
            placeholder={field.placeholder}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "multi-chips":
      return (
        <Field as="div" label={field.label} hint={field.helper} required={field.required}>
          <MultiSelectChips
            value={value || []}
            onChange={setValue}
            options={field.options}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "freetext":
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <FreeText
            value={value}
            onChange={setValue}
            placeholder={field.placeholder}
            maxLength={field.maxLength}
            rows={field.rows}
            ariaLabel={field.label}
          />
        </Field>
      );

    case "money":
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <MoneyInput value={value} onChange={setValue} placeholder={field.placeholder} />
        </Field>
      );

    case "percent":
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <PercentInput
            value={value}
            onChange={setValue}
            min={field.min}
            max={field.max}
            step={field.step}
            placeholder={field.placeholder}
          />
        </Field>
      );

    default:
      return (
        <Field label={field.label} hint={field.helper} required={field.required}>
          <Input
            value={value ?? ""}
            placeholder={field.placeholder}
            onChange={(event) => setValue(event.target.value)}
            className="h-9"
          />
        </Field>
      );
  }
}
