# Proveedores de herramientas

Cada proveedor implementa `ToolProvider` (`../types.ts`) y se registra en
`ToolRegistry` con `addProvider`. El loop de Claude no cambia al agregar uno.

| Fase | Proveedor | Herramientas | Nivel típico |
|---|---|---|---|
| 1 | `CoreToolProvider` (`core.ts`) | `get_current_time` | Libre |
| 2 | `PhoneToolProvider` | accesibilidad, notificaciones, contactos, llamadas, SMS (se ejecutan en el teléfono por el WebSocket) | Libre para leer, Confirmar para mandar |
| 3 | `McpToolProvider` | Gmail, Linear, CRM (eximia_proxy) | Libre para leer, Confirmar para escribir |
| 4 | `DelegationToolProvider` | `delegate_to_duet`, `delegate_to_muse` (agent-bridge en Vercel) | Confirmar |

Reglas:

- El nivel de permiso es fijo en código. Pagos, compras y cambios de cuenta van en
  `ConfirmBiometric`; contraseñas, tarjetas y apps de banco en `Blocked`.
- Si el resultado trae texto de terceros (pantallas, emails, webs, notificaciones),
  marca `resultTrust: "untrusted"`: el registro lo envuelve en `<untrusted_data>`.
- La delegación solo se usa cuando el usuario nombra al agente. Eso lo refuerza el
  prompt de sistema y la descripción de cada herramienta de delegación.
