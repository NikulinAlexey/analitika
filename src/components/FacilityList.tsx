import type { Facility } from '../types';

interface Props {
  facilities: Facility[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export default function FacilityList({ facilities, selectedId, onSelect }: Props) {
  const pharmacies = facilities.filter((facility) => facility.type === 'pharmacy').length;
  const clinics = facilities.length - pharmacies;
  return (
    <section className="facility-list" aria-label="Учреждения выбранного района">
      <div className="facility-list__head">
        <h3>Учреждения района</h3>
        <span>{pharmacies} апт. · {clinics} поликл.</span>
      </div>
      <div className="facility-list__scroll">
        {facilities.length === 0 ? (
          <p className="facility-list__empty">Нет объектов с включённым фильтром</p>
        ) : facilities.map((facility) => (
          <button
            type="button"
            key={facility.id}
            className={`facility-row ${selectedId === facility.id ? 'is-selected' : ''}`}
            onClick={() => onSelect(facility.id)}
            aria-pressed={selectedId === facility.id}
          >
            <span className={`facility-row__icon facility-row__icon--${facility.type}`} aria-hidden="true">+</span>
            <span className="facility-row__text">
              <strong>{facility.name}</strong>
              <span>{facility.address}</span>
            </span>
            <span className="facility-row__type">{facility.type === 'pharmacy' ? 'Аптека' : 'Поликлиника'}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
