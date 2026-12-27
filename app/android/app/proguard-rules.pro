# GreenWatch Release R8 Rules (Capacitor 9 + AGP 9 Full Mode)
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep Capacitor core bridge & JS interface methods
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.annotation.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

# Keep official Capacitor plugins (@capacitor/app, browser, filesystem, local-notifications, share)
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.rnsit.greenwatch.MainActivity { *; }