# HAMUI API - cuentas y flujo de prueba

Base local: `http://localhost:3000/api`

Todos los endpoints protegidos reciben `Authorization: Bearer <access_token>`.
El token se obtiene en `POST /auth/login`.

HAMUI no crea cuentas predeterminadas. Las cuentas de negocio, cajero y
delivery se generan desde los paneles autorizados y sus credenciales se
muestran al finalizar cada alta.

## Auth

### `POST /auth/login` - publico

```json
{ "username": "usuario_asignado", "password": "contrasena_asignada" }
```

Devuelve `access_token`, `userId`, `role` y, segun el rol,
`businessId`, `cashierId`, `deliveryId`, `business` o `delivery`.

### `POST /auth/register` - publico

Registro de customer compatible con el formulario actual. Body minimo:

```json
{
  "username": "cliente2",
  "password": "Hamui123!",
  "email": "cliente2@hamui.test",
  "firstName": "Cliente"
}
```

## Negocios

- `GET /businesses`: publico. Lista solo activos y aprobados. Incluye
  coordenadas, categoria, `iconKey`, imagen, horario, apertura y rating.
- `GET /businesses/:id`: publico.
- `GET /admin/businesses`: solo `admin`; incluye todos.
- `POST /businesses`: solo `admin`; crea negocio y cuenta propietaria.

Campos adicionales para la cuenta propietaria:

```json
{
  "name": "Cafe Sacaba",
  "category": "Restaurante",
  "description": "Cafe y almuerzos",
  "address": "Sacaba Centro",
  "zone": "Sacaba Centro",
  "latitude": -17.3972,
  "longitude": -66.0384,
  "ownerUsername": "cafe_sacaba",
  "ownerEmail": "cafe@hamui.test",
  "temporaryPassword": "Hamui123!"
}
```

La respuesta contiene `{ business, account }`; `account` muestra una sola vez
las credenciales temporales, rol y `businessId`.

## Cajeros

- `GET /businesses/:businessId/staff`: `admin` o propietario del negocio.
- `POST /businesses/:businessId/staff`: `admin` o propietario.
- `PATCH /businesses/:businessId/staff/:staffId`: `admin` o propietario.
- `DELETE /businesses/:businessId/staff/:staffId`: soft delete y desactiva login.

Body de alta:

```json
{
  "name": "Ana Caja",
  "phone": "70000010",
  "usernameOrEmail": "ana.caja@hamui.test",
  "temporaryPasswordOrPin": "123456",
  "role": "cashier",
  "status": "active",
  "shift": "morning"
}
```

## Deliveries

- `GET /delivery/drivers`: solo `admin`.
- `POST /delivery/drivers`: solo `admin`; crea perfil y usuario.
- `PATCH /delivery/drivers/:id/status`: solo `admin`.
- `PATCH /delivery/drivers/:id/availability`: admin o el mismo delivery.
- `POST /delivery/drivers/:id/location`: admin o el mismo delivery.
- `DELETE /delivery/drivers/:id`: desactiva perfil y login.

## Pedidos

- `POST /orders`: customer autenticado.
- `GET /orders/user/:userId`: customer propietario o admin.
- `GET /orders/business/:businessId`: admin, propietario o cashier asociado.
- `POST /orders/:id/accept`: negocio/cashier.
- `POST /orders/:id/preparing`: negocio/cashier.
- `POST /orders/:id/ready`: negocio/cashier.
- `GET /orders/available/delivery`: delivery/admin.
- `POST /orders/:id/assign-delivery`: delivery/admin.
- `GET /orders/delivery/:deliveryId`: mismo delivery/admin.
- `POST /orders/:id/picked-up`: delivery/cashier/admin.
- `POST /orders/:id/delivered`: delivery/admin.

## Prueba manual

1. Iniciar Docker con `docker compose up -d`.
2. Iniciar servicios con `pnpm.cmd run start:all:dev`.
3. Entrar con el admin existente y registrar un negocio con sus credenciales.
4. Entrar en Partners con esa cuenta y registrar un cajero.
5. Entrar en Cashier con la cuenta creada por el negocio.
6. Desde Admin registrar un delivery y entrar en su app.
7. Registrar un customer desde la app Customer y crear un pedido.
8. Aceptar y marcar listo desde negocio/cajero.
9. Tomar, retirar y entregar desde Delivery.
10. Volver a Customer para comprobar el estado final.
