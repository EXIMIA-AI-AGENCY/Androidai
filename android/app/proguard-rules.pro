# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-keepclassmembers @kotlinx.serialization.Serializable class agency.eximia.assistant.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
