# Agregar una institución financiera

Una institución es un conjunto de adaptadores registrados en una lista. Recibir, deduplicar, conciliar, confirmar y mostrar son procesos genéricos: no cambian al agregar una.

## Piezas

| Pieza | Dónde | Conoce |
|---|---|---|
| Lector (`DocumentReader`) | `src/infrastructure/ingestion/readers` | un formato de archivo, ninguna institución |
| Formato compartido | `src/infrastructure/ingestion/formats` | una norma o un modelo público, como OFX |
| Adaptador (`SourceAdapter`) | `src/infrastructure/ingestion/institutions/<id>` | un documento o un aviso de una institución |
| Institución (`Institution`) | el `index.ts` de esa carpeta | sus adaptadores |
| Registro | `src/infrastructure/ingestion/institutions/index.ts` | las instituciones disponibles |

Las interfaces están en `src/application/ingestion/adapters.ts` y los esquemas en `src/contracts/institutions.ts` y `src/contracts/ingestion.ts`.

## Pasos

1. Reúne la estructura del documento desde una fuente pública y cítala en el adaptador. No uses documentos reales.
2. Crea `institutions/<id>/` y un adaptador por documento o tipo de aviso:
   - `profile`: formatos, productos, capacidades (`provides`) y en qué se basa el formato (`evidence`). La interfaz se arma con estos datos.
   - `recognizes`: `certain` solo si el contenido identifica a la institución; `possible` si coincide la estructura.
   - `parse`: entrega hechos normalizados. Usa `rows.ts` y `values.ts`. Lo que no se entiende se informa con un aviso; nunca se completa ni se omite en silencio.
   - `version`: súbela cuando el mismo documento pase a leerse de otra manera.
3. Exporta la `Institution` y agrégala a la lista de `institutions/index.ts`.
4. Si el archivo viene en un formato nuevo, agrega su lector en `readers/`. Si lo interpreta una biblioteca, va en `readers/isolated`: corre en un hilo aparte, con límite de tiempo y de memoria.

No se tocan el dominio, los casos de uso, la base ni la interfaz. Si hace falta, el contrato está incompleto: propón el cambio antes de agregar un caso especial.

## Reglas

- Los importes son `bigint` en la unidad menor. Un decimal que no cabe en la moneda no se redondea: se rechaza.
- `direction` es respecto de la cuenta: `out` saca dinero o aumenta la deuda.
- Una tarjeta en dos monedas son dos secciones.
- Una cuota informa su total solo si la fuente lo dice y no incluye intereses.
- De una cuenta o una tarjeta solo salen los últimos dígitos.
- Un correo solo se lee si el proveedor autenticó el dominio del remitente.
- Todo lo importado espera la confirmación de la persona.

## Pruebas requeridas

- Los mismos hechos leídos desde cada formato que admite, con documentos generados en `scripts/ingestion/documents.ts`.
- Una fila ilegible, un total que no cuadra y una columna que falta.
- Cambio de año, dos movimientos idénticos el mismo día y, si corresponde, cuotas y moneda extranjera.
- Un remitente parecido y uno sin autenticar, si lee correos.

`tests/unit/ingestion/extension.test.ts` recorre el proceso completo con una institución ficticia y comprueba que ninguna otra parte del código nombre a una institución.

## Probarlo en local

`pnpm db:local --escenario` arma la base del escenario y deja documentos y correos ficticios en `data/importacion`, fuera de Git. Para simular que llega un correo, agrégalo al final de `correos.json`.
