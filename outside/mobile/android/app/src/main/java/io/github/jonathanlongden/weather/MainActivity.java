package io.github.jonathanlongden.weather;

import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewTreeObserver;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState == null) holdStartupScreen(1600);
    }

    /** Keep the startup screen (app icon + "Wilbous Apps") up for a moment so people can read it. */
    private void holdStartupScreen(long ms) {
        if (Build.VERSION.SDK_INT < 31) return;
        final long until = SystemClock.uptimeMillis() + ms;
        final View content = findViewById(android.R.id.content);
        content.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                if (SystemClock.uptimeMillis() < until) return false;
                content.getViewTreeObserver().removeOnPreDrawListener(this);
                return true;
            }
        });
        content.postDelayed(content::invalidate, ms + 50);
    }
}
