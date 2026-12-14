// Se importa antes que las bibliotecas. Un archivo puede hacer que escriban un aviso por cada byte, y si la memoria se agota
// dentro de la consola, que es código nativo, se cierra el proceso completo y no solo este hilo.
for (const name of Object.keys(console)) Reflect.set(console, name, () => {})
