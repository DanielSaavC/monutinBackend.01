# 🚀 Guía de Inicio Rápido - Hamui Backend

¡Bienvenido al Backend de Hamui! Esta guía te ayudará a levantar todo el sistema desde cero, incluso si es tu primera vez trabajando con este proyecto o con microservicios.

## 📋 ¿Qué es este proyecto?

Este es el "corazón" de Hamui. Es un sistema de microservicios que maneja usuarios, pedidos, negocios y repartidores. Para que funcione, necesita una base de datos (**PostgreSQL**) y un sistema de mensajería (**Redis**).

---

## 🛠 Paso 1: Requisitos previos

Asegúrate de tener instalado lo siguiente en tu computadora:

1.  **Node.js** (Versión 18 o superior).
2.  **pnpm**: Es el manejador de paquetes que usamos (más rápido que npm).
    *   Instálalo con: `npm install -g pnpm`
3.  **Docker Desktop**: Necesario para correr la base de datos sin configurar nada manual en tu PC.
    *   [Descárgalo aquí](https://www.docker.com/products/docker-desktop/) y asegúrate de que esté abierto.

---

## 🚀 Paso 2: Configuración paso a paso

Sigue estos comandos en tu terminal (dentro de la carpeta `Backend`):

### 1. Entrar a la carpeta
```bash
cd Backend
```

### 2. Instalar dependencias
Esto descargará todas las librerías necesarias para que el código funcione.
```bash
pnpm install
```

### 3. Configurar variables de entorno
El sistema necesita saber cómo conectarse a la base de datos. Crea una copia del archivo de ejemplo:
```bash
cp .env.example .env
```
*(Si estás en Windows PowerShell usa: `copy .env.example .env`)*

### 4. Levantar los contenedores (Docker)
Este es el paso más importante. Docker creará automáticamente tu Base de Datos y Redis por ti.
```bash
docker-compose up -d
```
*   **¿Qué hace esto?** Descarga las imágenes de PostgreSQL y Redis y las pone a correr en segundo plano.
*   **¿Cómo sé si funcionó?** Abre Docker Desktop o escribe `docker ps` en tu terminal. Deberías ver dos contenedores llamados `hamui-postgres` y `hamui-redis`.

---

## 🏃 Paso 3: Iniciar el sistema

Ahora que la base de datos está lista, inicia todos los microservicios:

```bash
pnpm run start:all:dev
```

**¿Qué pasará ahora?**
Se abrirán varios procesos al mismo tiempo. Verás muchos logs en la terminal. Cuando veas que dice "Nest application successfully started", el sistema está listo.

*   El **Gateway** (la puerta de entrada) estará en: `http://localhost:3000`

---

## 🧪 Paso 4: Cargar datos de prueba (Seed)

Para que no tengas el sistema vacío, ejecuta este comando para cargar negocios y categorías de ejemplo:

```bash
pnpm ts-node scripts/seed.ts
```

## Notificaciones push (FCM HTTP v1)

El Gateway conserva cada notificacion en PostgreSQL y la entrega por socket.
El push es opcional: si Firebase no esta configurado, funciona como no-op sin
interrumpir el centro de notificaciones.

Para habilitarlo, configure `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` y
`FIREBASE_PRIVATE_KEY` con una cuenta de servicio autorizada para Firebase
Cloud Messaging. En `.env`, represente los saltos de linea de la clave privada
como `\n` y nunca agregue el archivo JSON de credenciales al repositorio.

Los clientes registran el token con `POST /api/notifications/devices` usando
`{ "token", "platform": "android|ios|web", "appType" }` y lo eliminan con
`DELETE /api/notifications/devices/:token` (token codificado para URL). Ambos
endpoints requieren JWT y el Gateway deriva los destinatarios permitidos del
token autenticado; el cliente no puede suministrar `recipientKeys`.

FCM recibe mensajes exclusivamente `data-only`, con
`kind=persistent_notification` y `notification` como JSON de
`NotificationView`. El cliente debe pasar socket y push por la misma
deduplicacion por `id/eventId`; solo esa capa crea la notificacion local y usa
`hamui.wav` cuando `playSound` es verdadero.

---

## ❓ Preguntas Frecuentes

*   **¿Tengo que hacer esto cada vez?** No. La próxima vez solo asegúrate de que Docker esté abierto y corre `pnpm.cmd run start:all:dev`.
*   **¿Cómo apago todo?**
    *   Para el código: Presiona `Ctrl + C` en la terminal.
    *   Para los contenedores: `docker-compose stop`.
*   **¿Cómo borro todo para empezar de nuevo?**
    *   `docker-compose down -v` (esto borrará también los datos de la base de datos).

---

¡Listo! Ya tienes el backend de Hamui funcionando en tu máquina local. 🎉
