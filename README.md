# Ruleta de premios

App web instalable (PWA) para sortear premios en una fiesta desde una tablet Android. Funciona sin internet.

- **Ruleta:** cada persona ingresa su DNI y gira una vez. El sorteo reproduce un bowl de papelitos: hay uno por cada premio que queda y el resto, hasta completar la gente que falta girar, son "sin premio".
- **Premios sobrantes:** si al cerrar la ruleta quedan premios, se pueden sortear por DNI entre quienes no ganaron.
- **Panel de organización:** se abre manteniendo apretado el título y pide un PIN. Desde ahí se carga la fila, se pasa de etapa, se exportan los resultados (CSV) y se hacen respaldos (JSON).

Los datos (DNIs y resultados) se guardan solamente en el dispositivo, en IndexedDB. Este repositorio tiene solo el código.

## Desarrollo

```sh
node tools/serve.mjs          # http://localhost:8080/
npm test                      # pruebas del motor de sorteo (Node)
node tests/e2e.mjs            # pruebas de punta a punta en Chrome sin ventana, incluida la actualización desde 1.0.1
node tools/make-icons.mjs     # regenera los íconos
```

Para publicar una versión nueva, cambiá `js/version.js`. Las tablets solo la toman cuando un administrador toca "Buscar actualización" en el panel.
