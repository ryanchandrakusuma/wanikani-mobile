import { useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useSettings } from "../contexts/SettingsContext";
import { MIN_PILE_MAX, MIN_PILE_MIN } from "../db/settings";
import { radius, spacing, useTheme } from "../theme";
import { NumberStepper } from "./NumberStepper";
import { Panel } from "./Panel";

/** 1080 → "18:00". */
export function formatMinutes(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function minutesToDate(minutes: number): Date {
  const d = new Date();
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d;
}

/** Settings → Reminders: what to be reminded about, and when not to be. */
export function RemindersPanel() {
  const theme = useTheme();
  const { reminders: r, updateReminders, notificationsBlocked } = useSettings();
  const update = (change: Parameters<typeof updateReminders>[0]) => void updateReminders(change);

  return (
    <Panel title="Reminders">
      {notificationsBlocked && (
        <View style={styles.blocked}>
          <Text style={[styles.note, { color: theme.danger }]}>
            Notifications are turned off for this app in your phone&apos;s settings.
          </Text>
          <Pressable onPress={() => void Linking.openSettings()} accessibilityRole="button" hitSlop={8}>
            <Text style={{ color: theme.primary, fontWeight: "600" }}>Open phone settings</Text>
          </Pressable>
        </View>
      )}

      <ToggleRow label="New reviews unlocked" value={r.reviewsEnabled} onChange={(v) => update({ reviewsEnabled: v })} />
      {r.reviewsEnabled && (
        <>
          <NumberStepper
            label="Minimum reviews waiting"
            value={r.minPile}
            min={MIN_PILE_MIN}
            max={MIN_PILE_MAX}
            step={1}
            onChange={(n) => update({ minPile: n })}
            inputLabel="Minimum reviews waiting"
            decreaseLabel="Decrease minimum reviews waiting"
            increaseLabel="Increase minimum reviews waiting"
            testID="min-pile"
          />
          <Text style={[styles.note, { color: theme.textMuted }]}>
            At most one reminder an hour. 1 means remind about any new review.
          </Text>
        </>
      )}

      <ToggleRow label="Daily lesson reminder" value={r.lessonEnabled} onChange={(v) => update({ lessonEnabled: v })} />
      {r.lessonEnabled && (
        <TimeRow label="Lesson reminder time" value={r.lessonTime} onChange={(m) => update({ lessonTime: m })} />
      )}

      <ToggleRow label="Daily review summary" value={r.summaryEnabled} onChange={(v) => update({ summaryEnabled: v })} />
      {r.summaryEnabled && (
        <TimeRow label="Summary time" value={r.summaryTime} onChange={(m) => update({ summaryTime: m })} />
      )}

      <ToggleRow label="Quiet hours" value={r.quietEnabled} onChange={(v) => update({ quietEnabled: v })} />
      {r.quietEnabled && (
        <>
          <TimeRow label="Quiet from" value={r.quietStart} onChange={(m) => update({ quietStart: m })} />
          <TimeRow label="Quiet until" value={r.quietEnd} onChange={(m) => update({ quietEnd: m })} />
          <Text style={[styles.note, { color: theme.textMuted }]}>
            New-review reminders wait until quiet hours end. Daily reminders still come at the time you set.
          </Text>
        </>
      )}
    </Panel>
  );
}

function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <Text style={{ color: theme.text, fontSize: 15, flexShrink: 1 }}>{label}</Text>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={label}
        trackColor={{ true: theme.primary }}
      />
    </View>
  );
}

/**
 * A time shown as HH:MM. Tapping opens the phone's clock picker: a dialog on
 * Android, an inline wheel on iOS.
 */
function TimeRow({ label, value, onChange }: { label: string; value: number; onChange: (minutes: number) => void }) {
  const theme = useTheme();
  const [showInline, setShowInline] = useState(false);

  const fromPicker = (event: DateTimePickerEvent, date?: Date) => {
    if (event.type !== "set" || !date) return;
    onChange(date.getHours() * 60 + date.getMinutes());
  };

  const open = () => {
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({ value: minutesToDate(value), mode: "time", is24Hour: true, onChange: fromPicker });
    } else {
      setShowInline((s) => !s);
    }
  };

  return (
    <View>
      <View style={styles.row}>
        <Text style={{ color: theme.text, fontSize: 15, flexShrink: 1 }}>{label}</Text>
        <Pressable
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${formatMinutes(value)}`}
          style={({ pressed }) => [styles.time, { borderColor: theme.border, opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>{formatMinutes(value)}</Text>
        </Pressable>
      </View>
      {showInline && Platform.OS !== "android" && (
        <DateTimePicker value={minutesToDate(value)} mode="time" display="spinner" is24Hour onChange={fromPicker} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md, minHeight: 44 },
  note: { fontSize: 14, lineHeight: 20, flexShrink: 1 },
  blocked: { gap: spacing.xs },
  time: {
    minWidth: 80, height: 40, borderWidth: 1, borderRadius: radius.sm, alignItems: "center", justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
});
