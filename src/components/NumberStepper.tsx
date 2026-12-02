import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { radius, spacing, useTheme } from "../theme";

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (n: number) => void;
  /** Screen-reader name of the number box, e.g. "Daily lesson limit". */
  inputLabel: string;
  /** Screen-reader names of the buttons, e.g. "Decrease daily lesson limit". */
  decreaseLabel: string;
  increaseLabel: string;
  testID?: string;
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** A label with − [typeable number] + controls. */
export function NumberStepper(props: Props) {
  const theme = useTheme();
  const { label, value, min, max, step, onChange } = props;
  return (
    <View style={styles.row}>
      <Text style={{ color: theme.text, fontSize: 15, flexShrink: 1 }}>{label}</Text>
      <View style={styles.stepper}>
        <StepButton
          label="−"
          accessibilityLabel={props.decreaseLabel}
          disabled={value <= min}
          onPress={() => onChange(clamp(value - step, min, max))}
        />
        <NumberInput
          key={value}
          value={value}
          min={min}
          max={max}
          onCommit={onChange}
          accessibilityLabel={props.inputLabel}
          testID={props.testID}
        />
        <StepButton
          label="+"
          accessibilityLabel={props.increaseLabel}
          disabled={value >= max}
          onPress={() => onChange(clamp(value + step, min, max))}
        />
      </View>
    </View>
  );
}

/**
 * The value as a typeable number. Saved when editing ends (Done or tapping
 * away); out-of-range values are corrected, an empty box restores the old one.
 * Re-mounted (via `key`) whenever the saved value changes, e.g. from − / +.
 */
function NumberInput({ value, min, max, onCommit, accessibilityLabel, testID }: {
  value: number; min: number; max: number; onCommit: (n: number) => void;
  accessibilityLabel: string; testID?: string;
}) {
  const theme = useTheme();
  const [text, setText] = useState(String(value));

  const commit = () => {
    const typed = parseInt(text, 10);
    if (Number.isNaN(typed)) {
      setText(String(value));
      return;
    }
    const next = clamp(typed, min, max);
    setText(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <TextInput
      value={text}
      onChangeText={(t) => setText(t.replace(/[^0-9]/g, ""))}
      onEndEditing={commit}
      keyboardType="number-pad"
      returnKeyType="done"
      maxLength={String(max).length}
      selectTextOnFocus
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      style={[styles.input, { color: theme.text, borderColor: theme.border }]}
    />
  );
}

function StepButton({ label, accessibilityLabel, disabled, onPress }: {
  label: string; accessibilityLabel: string; disabled: boolean; onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={8}
      style={({ pressed }) => [
        styles.button,
        { borderColor: theme.border, opacity: disabled ? 0.35 : pressed ? 0.7 : 1 },
      ]}
    >
      <Text style={{ color: theme.text, fontSize: 20, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md },
  stepper: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  button: {
    width: 40, height: 40, borderWidth: 1, borderRadius: radius.sm, alignItems: "center", justifyContent: "center",
  },
  input: {
    fontSize: 18, fontWeight: "700", textAlign: "center",
    minWidth: 60, height: 40, borderWidth: 1, borderRadius: radius.sm, paddingVertical: 0, paddingHorizontal: spacing.sm,
  },
});
