package com.rnsit.greenwatch;

import android.Manifest;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "LocationHelper",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        )
    }
)
public class LocationHelperPlugin extends Plugin {

    @PluginMethod
    public void ensureLocationReady(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "onLocationPermissionResult");
            return;
        }
        checkGpsOrPrompt(call);
    }

    @PermissionCallback
    private void onLocationPermissionResult(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("enabled", false);
            ret.put("openedSettings", false);
            call.resolve(ret);
            return;
        }
        checkGpsOrPrompt(call);
    }

    private void checkGpsOrPrompt(PluginCall call) {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        boolean enabled = lm != null && (
            lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
            || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        );
        if (enabled) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("enabled", true);
            ret.put("openedSettings", false);
            call.resolve(ret);
            return;
        }
        if (getActivity() == null) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("enabled", false);
            ret.put("openedSettings", false);
            call.resolve(ret);
            return;
        }
        getActivity().runOnUiThread(() -> new AlertDialog.Builder(getActivity())
            .setTitle("Turn On Location")
            .setMessage("Location is currently turned off. Enable GPS so GreenWatch can verify your plantation spot.")
            .setCancelable(false)
            .setPositiveButton("Turn On", (dialog, which) -> {
                Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
                getActivity().startActivity(intent);
                JSObject ret = new JSObject();
                ret.put("granted", true);
                ret.put("enabled", false);
                ret.put("openedSettings", true);
                call.resolve(ret);
            })
            .setNegativeButton("Cancel", (dialog, which) -> {
                JSObject ret = new JSObject();
                ret.put("granted", true);
                ret.put("enabled", false);
                ret.put("openedSettings", false);
                call.resolve(ret);
            })
            .show());
    }
}