#!/usr/bin/env bash
# Install, open, and check that the app draws what it should without crashing.
#   android-smoke.sh APK APP_ID "text that must be on the first screen"
set -u
APK=$1; APP=$2; EXPECT=$3
mkdir -p smoke
adb install -r "$APK" || exit 1
# A slow emulator throws "not responding" boxes for its own system apps over the top of ours.
adb shell settings put global hide_error_dialogs 1
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1
adb logcat -c
adb shell monkey -p "$APP" -c android.intent.category.LAUNCHER 1 >/dev/null
found=no
for _ in $(seq 1 20); do
  sleep 5
  # A screen that is always moving can keep uiautomator waiting, so cap it.
  timeout 25 adb shell uiautomator dump /sdcard/ui.xml 2>&1 | tail -1
  timeout 20 adb pull /sdcard/ui.xml smoke/ui.xml >/dev/null 2>&1
  if grep -qi "$EXPECT" smoke/ui.xml 2>/dev/null; then found=yes; break; fi
  # Close only a box about some other app; one about ours is a real failure.
  if grep -q "responding" smoke/ui.xml 2>/dev/null && ! grep -qi "$EXPECT isn" smoke/ui.xml; then
    adb shell am force-stop com.google.android.googlesdksetup
    adb shell input keyevent 4; sleep 2
    adb shell monkey -p "$APP" -c android.intent.category.LAUNCHER 1 >/dev/null
  fi
done
timeout 60 adb exec-out screencap -p > smoke/first-screen.png
echo "--- text on screen"
grep -oE '(text|content-desc)="[^"]+"' smoke/ui.xml | sort -u | head -60
# Back must not crash, and the app must come back afterwards.
adb shell input keyevent 4; sleep 2
adb shell monkey -p "$APP" -c android.intent.category.LAUNCHER 1 >/dev/null; sleep 5
timeout 60 adb logcat -d > smoke/logcat.txt
echo "--- web errors"; grep -E "Capacitor/Console.*(Error|error)" smoke/logcat.txt | head
if grep -A25 "FATAL EXCEPTION" smoke/logcat.txt | grep -q "$APP"; then
  echo "CRASHED"; grep -A25 "FATAL EXCEPTION" smoke/logcat.txt; exit 1
fi
adb shell pidof "$APP" >/dev/null || { echo "not running"; exit 1; }
[ "$found" = yes ] || { echo "never saw: $EXPECT"; exit 1; }
echo "SMOKE TEST PASSED: saw \"$EXPECT\", no crash"
