# Saldo: dinero en perspectiva

**Referencia visual aprobada por el Product Owner: Light First.** Todos los módulos futuros deben conservar esta identidad. El preview privado con datos sintéticos está autorizado, sujeto a los gates de la especificación.

Antes de crear o cambiar una vista, reutilizar los tokens y componentes de abajo. La especificación de producto conserva la autoridad sobre contratos, contabilidad y capacidades; este documento fija su aplicación visual.

- Superficies: blanco #FFFFFF para el espacio de trabajo; marfil #F6F7F3 para navegación y contexto. Carbon #141B17 para cifras. Forest #15392B para acciones y series; menta #B9E7C5 para fondos de apoyo. Terracota #A33F3F para alertas y gastos. Divisores #E5E8E2.
- Geist Sans local. Títulos 28–32 px, cifra principal 48–72 px, importes de fila 16–20 px tabulares, cuerpo 16 px y metadatos 14 px. Sin etiquetas ornamentales en mayúsculas.
- Escritorio: navegación de 224 px, lienzo con márgenes de 48 px, balance disponible y desglose en una misma franja; actividad a la izquierda y resumen mensual a la derecha. iPad: rail de 88 px. Teléfono: lectura vertical, acciones de 44 px y cinco destinos inferiores con área segura.
- El desglose de liquidez y la comparación ingresos/gastos son proporciones calculadas con bigint. Solo el resultado normalizado para dibujar se convierte a number. Importes y cobertura permanecen visibles en texto. No se dibujan históricos, cupos ni proyecciones inexistentes.
- Separación por espacio y divisores; paneles solo para agrupar información de naturaleza distinta. Radios 6 px en controles y 12 px en paneles. Sin sombras ni gradientes. Estados hover/active con color, foco visible, sin movimiento de contenido.
- Oscuro: superficie #151A17, navegación #101411, texto #EEF1EA y secundario #AFBAB2. Menta para acentos pequeños, sin invertir ciegamente grandes superficies. Claro inicial; sistema y selección manual persisten en cookie.

## Implementación que se debe reutilizar

- `src/app/design-tokens.css`: única definición de colores semánticos para ambos temas, radios, tipografía, espaciado base, altura táctil y duración de interacción. `globals.css` contiene composición adaptable; no duplicar paletas ni introducir colores por módulo.
- `PageHeader`, `Section`, `Notice`, `LoadError`, `Loading` y `Unavailable`: títulos, agrupación, cobertura y estados. `buttonStyles` y `fieldStyles`: acciones y controles con foco visible y altura mínima de 44 px. Formularios con etiqueta visible asociada por id, selectores nativos de 44 px y filtros en la URL. La composición responde al espacio disponible también con texto al 200%.
- `DetailDialog`: los desgloses de Inicio, las consultas de detalle y las listas auxiliares de Automatización se abren en un diálogo con título, cierre de 44 px, Escape, foco contenido y retorno al disparador. Contenido largo con desplazamiento interno; conserva superficies y tokens en claro y oscuro.
- `Amount` y `Measured`: únicos componentes para importes y cobertura. No convertir dinero a number; conservar `unknown` y `estimated`. Un gráfico necesita datos del contrato y valores legibles fuera del color.
- `MovementList`: cómoda por defecto para Inicio; `compact` solo en el explorador y desde 1100 px. Cuenta alineada en columna propia, sin reducir el tamaño del texto ni el área táctil de acciones. Listas paginadas, sin falsos totales generales.
- `MovementIcon`: Lucide, misma familia y trazo; categoría explícita reconocida, nunca inferencia por nombre del comercio. Transferencias y pagos propios conservan su símbolo de operación. Si falta categoría o es nueva, usar el símbolo neutral; el texto siempre explica el contenido.
- Navegación: `Cuentas` y `Tarjetas y deudas` en escritorio; títulos completos dentro de las vistas. Etiquetas de una línea a escala habitual, sin truncar ni ocultar destinos. iPad conserva rótulos breves y móvil cinco destinos.

Validar cada nueva vista con datos sintéticos en claro primero y oscuro después: Mac, iPad, iPhone, teclado, contraste, movimiento reducido y desbordes. Ejecutar `pnpm check` y `pnpm test:e2e`; mantener ≤200 KB gzip por ruta. No añadir controles para capacidades pendientes ni usar gradientes, sombras o tarjetas repetidas como relleno.

## Skills y criterio aplicado

`ui-ux-pro-max`, nextlevelbuilder/ui-ux-pro-max-skill, commit a1f412b4217817b7a6425351b3e8611aa1c4489e. Revisados instrucciones, scripts Python y licencia MIT; búsqueda local con biblioteca estándar, sin red ni instalación de dependencias. Copia local en `.codex/skills/ui-ux-pro-max` (no publicable).

Generación `personal finance fintech light --design-system --density 7`: útil para shell y densidad; paleta oscura/dorado/violeta descartada por contradecir Light First. Segunda consulta `fintech light mode`: superficies claras correctas, composición de landing descartada. Búsquedas específicas: `financial dashboard` (product), `compare categories` (chart), `financial legibility` (typography), `focus not obscured` y `mobile bottom navigation` (ux), `server components bundle` (nextjs). Aplicadas etiquetas directas, foco libre de barra fija y gráficos sin JS cliente; se conserva Geist por especificación.

`frontend-design` de anthropics/skills, c82f95bc9d46711013adb11f692bcd915f559ce0: composición propia a partir de liquidez y cobertura, sin piezas de landing ni tarjetas idénticas. `web-design-guidelines` y `react-best-practices` de vercel-labs/agent-skills, 18e8440f8e9eebe072fe1617bf19af957e942a97: HTML semántico, estado en URL, tema sin parpadeo desde servidor, consultas paralelas y límites cliente pequeños. `find-skills`: verificación de procedencia; sin CLI @latest ni paquetes nuevos.

Referencias oficiales consultadas: [Copilot](https://www.copilot.money/) (cifra y contexto financiero), [Monarch](https://www.monarch.com/) (organización de cuentas), [Linear](https://linear.app/) (navegación y densidad), [Wealthsimple](https://www.wealthsimple.com/en-ca) (economía de color y jerarquía). Se observaron páginas públicas y muestras de producto; sin acceso a cuentas privadas ni copia de activos o marcas.

Afinado final: búsquedas `search filter labels` (etiquetas visibles), `category icon fallback` (semántica y familia coherente). La consulta `compact financial transactions` devolvió controles compactos, no densidad de filas; no se usó como respaldo de la densidad. El reintento `data density` tampoco entregó una regla pertinente para filas; la densidad se resolvió con criterio de producto y capturas reales, sin atribuir esa decisión a la búsqueda. La recomendación de otra familia de iconos se descartó para conservar Lucide según la especificación.

## Refinamiento móvil aprobado

- Una acción propia por pantalla, junto al título o a su sección; Configuración no ofrece un registro financiero global. Inicio usa un mes por defecto y mueve el horizonte a su desglose; Planificación conserva un selector nativo compacto con aplicación explícita.
- Las consultas extensas y los formularios auxiliares usan `DetailDialog`: panel inferior en teléfono con áreas seguras y desplazamiento interno, centrado en escritorio. Las explicaciones breves de cobertura y cotización usan popover. `ActionChoices` muestra una acción y sus campos por vez sin alterar sus comandos.
- Los filtros de Movimientos dejan visible la lista, conservan el estado en URL y muestran cómo quitar cada filtro. Abonos y cargos se distinguen por el efecto firmado en la cuenta, con independencia del tipo contable.
- Las tarjetas usan forest para identidad y facturado pendiente, una barra sólo cuando cupo y deuda permiten calcularla y cifras secundarias agrupadas. El cupo nunca se suma al dinero propio ni reemplaza una ausencia de datos.
