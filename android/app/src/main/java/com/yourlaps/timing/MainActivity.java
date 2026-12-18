package com.yourlaps.timing;

import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Pantalla siempre encendida mientras se cronometra
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    // Botones de volumen como pulsadores físicos: Vol+ = TIEMPO, Vol- = GUARDAR
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0 && getBridge() != null) {
                String k = code == KeyEvent.KEYCODE_VOLUME_UP ? "volup" : "voldown";
                getBridge().getWebView().evaluateJavascript(
                    "window.__ylHwKey && window.__ylHwKey('" + k + "')", null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }
}
