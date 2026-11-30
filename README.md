# Медицинская аналитика — Северо-Западный ФО

Веб-приложение для аналитики продаж БАД по районам и учреждениям. Источник продаж — Excel-выгрузки агентов; координаты и поликлиники импортируются через официальный 2GIS API.

## Возможности

- **Карта 2GIS MapGL** — настоящая географическая подложка, полигоны районов СПб и ЛО, маркеры аптек и поликлиник, кластеры, tooltip и сенсорные жесты.
- **Карточка учреждения** — адрес, район, независимый селект периода, продажи и разрез препаратов. На мобильном используется нижняя шторка, на десктопе — модальное окно.
- **Список района** — учреждения выбранного района, включая объекты без продаж.
- **Данные** — KPI, фильтры, графики и таблица участников.
- **Мобильная шапка** — одна строка высотой 52 px: навигация и глобальный период всегда видимы, фильтры и выход находятся в бургер-меню.

## Стек и сеть

React + TypeScript + Vite, SCSS, MapGL JS API, Radix Dialog/Select/DropdownMenu, Vaul Drawer. Проект рассчитан на Node.js 20+.

Excel, GeoJSON районов и зашифрованные продажи загружаются из локального `public/data`. Для географической подложки MapGL нужен интернет. При offline или ошибке API показывается системное состояние только в области карты с кнопкой повтора; вкладка «Данные» продолжает работать.

## Ключи 2GIS

Используются две разные переменные:

- `DGIS_API_KEY` — Node-импорт Places/Geocoder. Не попадает в браузер и `dist`.
- `VITE_DGIS_MAPGL_KEY` — браузерный ключ Map Tiles/MapGL. Он виден в клиенте по назначению; в Platform Manager его нужно ограничить доменами и сервисами.

На время теста одну демо-строку можно назначить обеим переменным, если ей доступны нужные сервисы. `ACCESS_PIN` приложения не является ключом 2GIS. Реальные ключи не коммитятся.

## Подготовка данных

```bash
npm run districts:import                     # реальные границы СПб + ЛО -> districts.geojson
DGIS_API_KEY=... npm run facilities:import   # адреса и учреждения -> objects.json
npm run convert                              # Excel + objects.json -> sales.enc.json
```

1. `districts:import` использует OpenStreetMap/Nominatim с кэшем и задержкой между запросами. Получаются 18 районов СПб и 16 районов ЛО. Attribution: © OpenStreetMap contributors.
2. `facilities:import` извлекает адреса СПб из итоговых строк после дедупликации, геокодирует их через [Geocoder API](https://docs.2gis.com/en/api/search/geocoder/reference/3.0/items/geocode) и импортирует поликлиники через [Places API](https://docs.2gis.com/en/api/search/places/reference/3.0/items).
3. Ответы 2GIS и OSM кэшируются в `.cache/`. Не удаляйте кэш между импортами: повторный запрос расходует лимит.
4. При неточном адресе или конфликте района импорт не перезаписывает существующий справочник. Исправления добавляются в `src/data/facilities.manual.json` по `matchKey`: `name`, `district`, `lon`, `lat`; `skipDistrictCheck: true` предназначен только для вручную проверенных пограничных случаев.
5. `convert` работает без обращения к 2GIS, связывает продажи с `objectId`, восстанавливает район из справочника и шифрует результат AES-256-GCM.

До успешного `facilities:import` поддерживаются прежние `lon/lat`, но такие объекты помечаются как `legacy`, без выдуманных адресов или связей с продажами.

### Правила Excel

- Персональный файл одного агента берётся целиком; из общего Д6 исключаются агенты, покрытые персональными файлами.
- Даты преобразуются в `YYYY-MM-DD` без сдвига часового пояса.
- ID аптеки определяется нормализованным полным адресом и ИНН, при отсутствии ИНН — названием.
- Бонусы не экспортируются.

## Форматы

`records` в `sales.enc.json`:

```json
{ "d": "2026-10-01", "m": "2026-10", "a": "...", "sub": "...", "ct": null,
  "dst": "Приморский", "ch": "...", "p": "...", "n": "...", "pt": "...",
  "q": 1, "s": 1095, "o": "ph-..." }
```

`o` — ID объекта из `objects.json` или `null` вне импортированной карты. Общие итоги не зависят от наличия координат.

`objects.json`: `id`, `type`, `region`, `name`, `legalName`, `address`, `district`, `lon`, `lat`, `source`, `sourceId`, `coordinateStatus`; у аптек также `matchKey`. Координаты `x/y` и статические суммы продаж не используются.

`districts.geojson` — FeatureCollection с Polygon/MultiPolygon и свойствами `name`, `region`, `center`.

## Команды

```bash
npm install
npm run dev                # convert + audit, затем Vite
npm run districts:import   # обновить геометрию районов
npm run facilities:import  # нужен DGIS_API_KEY
npm run convert            # обновить продажи и выполнить аудит
npm run audit
npm run lint
npm run build
npm run preview
```

Для MapGL в команде разработки также должен быть доступен `VITE_DGIS_MAPGL_KEY`. После импорта новых адресов выполните `npm run convert`.

## Основные файлы

- `scripts/lib/sales-source.mjs` — общий parser и дедупликация Excel.
- `scripts/import-districts.mjs` — OSM -> GeoJSON районов.
- `scripts/import-facilities.mjs` — 2GIS -> локальный справочник.
- `src/pages/Home.tsx` — состояние фильтров, района и объекта.
- `src/components/AppHeader.tsx` — desktop/mobile шапка и бургер-меню.
- `src/components/MapView2Gis.tsx` — MapGL lifecycle, loading/offline/error/retry.
- `src/components/map-districts.ts` — полигоны и подписи районов.
- `src/components/map-facilities.ts` — маркеры и Clusterer.
- `src/components/FacilityDetailsDialog.tsx` — адаптивный Drawer/Dialog.
- `src/data/facilities.ts` — нормализация, группировка и аналитика объектов.
- `src/data/sales.ts` — расшифровка продаж.
