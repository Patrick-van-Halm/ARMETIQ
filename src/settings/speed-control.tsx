import { OptionSelect } from "@/components/option-select";

function speedLabel(speed: string) {
  return speed.charAt(0).toUpperCase() + speed.slice(1);
}

/** One dropdown for every speed choice: Normal plus the tiers the provider offers this model. */
export function SpeedControl({
  provider,
  speeds,
  value,
  disabled,
  id,
  label = "Speed",
  inheritLabel,
  className,
  size,
  onChange,
}: {
  provider: string;
  speeds: string[];
  value: string;
  disabled?: boolean;
  id?: string;
  label?: string;
  /** Adds a first option, with value "", that follows another setting. */
  inheritLabel?: string;
  className?: string;
  size?: "sm" | "default" | undefined;
  onChange: (speed: string) => void;
}) {
  const pricingNote =
    provider === "claude-code"
      ? "Fast mode uses paid Claude usage credits"
      : "Faster speeds may incur premium pricing";
  const options = [
    ...(inheritLabel === undefined ? [] : [{ value: "", label: inheritLabel }]),
    { value: "default", label: "Normal" },
    ...speeds.map((speed) => ({
      value: speed,
      label: `${speedLabel(speed)} ($)`,
    })),
  ];
  const known = options.some((option) => option.value === value);
  return (
    <OptionSelect
      id={id}
      label={id ? undefined : label}
      hoverNote={pricingNote}
      value={known ? value : "default"}
      options={options}
      disabled={disabled}
      className={className}
      size={size}
      onValueChange={onChange}
    />
  );
}
