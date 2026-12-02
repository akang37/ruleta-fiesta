# Ruleta de premios

App web instalable (PWA) para sortear premios en una fiesta desde una tablet Android. Funciona sin internet.

- **Primera ruleta:** cada persona carga nombre, apellido y DNI y gira una vez. El sorteo reproduce un bowl de papelitos: hay uno por cada premio que queda y el resto, hasta completar la gente que falta girar, son "sin premio".
- **Premios sobrantes:** si al cerrar la primera ruleta quedan premios, se pueden sortear por nombre entre quienes no ganaron.
- **Ruleta final:** 3 premios mayores sorteados por nombre entre todos los que giraron.
- **Panel de organización:** se abre manteniendo apretado el título y pide un PIN. Desde ahí se carga la fila, se pasa de etapa, se exportan los resultados (CSV) y se hacen respaldos (JSON).

Los datos (nombres, DNIs y resultados) se guardan solamente en el dispositivo, en IndexedDB. Este repositorio tiene solo el código.

## Desarrollo

```sh
node tools/serve.mjs          # http://localhost:8080/
npm test                      # pruebas del motor de sorteo (Node)
node tests/e2e.mjs            # pruebas de punta a punta en Chrome sin ventana
node tools/make-icons.mjs     # regenera los íconos
```

Para publicar una versión nueva, cambiá `js/version.js`. Las tablets solo la toman cuando un administrador toca "Buscar actualización" en el panel.
