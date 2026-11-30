import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { api } from '../../api';
import {
  addLocalDays, appointmentState, formatDayLabel, localClock, localDateString,
  localDateTimeToUtc, localMinutes, serviceColor, startOfWeek, weekdayIndex,
  type AppointmentState, type ServiceCode,
} from './agenda-utils';

type Appointment = {
  id: string;
  startsAt: string;
  endsAt: string;
  durationSnapshot: number;
  stationId: string;
  status: AppointmentState | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  pet: { id: string; name: string; size?: string };
  customer: { id: string; name: string; phone?: string };
  service: { id: string; code: ServiceCode; name: string };
};
type ScheduleSettings = {
  timezone: string;
  slotMinutes: number;
  hours: Array<{ weekday: number; startMinute: number; endMinute: number }>;
  stations: Array<{ id: string; name: string; active: boolean }>;
};
type Service = { id: string; code: ServiceCode; name: string; durationMinutes: number; priceCents: number };
type Customer = { id: string; name: string; phone: string };
type Pet = { id: string; name: string; size: string };
type ViewMode = 'DAY' | 'WEEK';
type StateFilter = 'ALL' | AppointmentState;

const DAY_SCALE = 2.2;
const STATE_LABEL: Record<AppointmentState | 'CANCELLED', string> = { SCHEDULED: 'Agendado', PENDING: 'Pendente', COMPLETED: 'Concluído', CANCELLED: 'Cancelado' };

export function AgendaBoard({ onLogout }: { onLogout: () => void }) {
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState(() => localDateString(new Date(), 'America/Sao_Paulo'));
  const [viewMode, setViewMode] = useState<ViewMode>('DAY');
  const [serviceFilter, setServiceFilter] = useState('ALL');
  const [stateFilter, setStateFilter] = useState<StateFilter>('ALL');
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [rescheduleAppointment, setRescheduleAppointment] = useState<Appointment | null>(null);
  const [showNewAppointment, setShowNewAppointment] = useState(false);

  const settings = useQuery({ queryKey: ['shop-settings'], queryFn: () => api<ScheduleSettings>('/settings') });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services') });
  const timezone = settings.data?.timezone ?? 'America/Sao_Paulo';
  const weekStart = startOfWeek(selectedDate);
  const rangeFrom = localDateTimeToUtc(weekStart, '00:00', timezone);
  const rangeTo = localDateTimeToUtc(addLocalDays(weekStart, 7), '00:00', timezone);
  const appointments = useQuery({
    queryKey: ['appointments', weekStart, timezone],
    queryFn: () => api<Appointment[]>(`/appointments?from=${encodeURIComponent(rangeFrom.toISOString())}&to=${encodeURIComponent(rangeTo.toISOString())}`),
    enabled: !!settings.data,
    refetchInterval: 60_000,
  });

  const activeAppointments = useMemo(() => (appointments.data ?? []).filter(item => {
    if (item.cancelledAt) return false;
    if (serviceFilter !== 'ALL' && item.service.id !== serviceFilter) return false;
    return stateFilter === 'ALL' || item.status === stateFilter;
  }), [appointments.data, serviceFilter, stateFilter]);

  const rescheduleMutation = useMutation({
    mutationFn: ({ item, startsAt }: { item: Appointment; startsAt: Date }) => api<Appointment>(`/appointments/${item.id}/reschedule`, {
      method: 'POST', body: JSON.stringify({ startsAt: startsAt.toISOString(), reason: 'Remanejamento pela agenda de post-its' }),
    }),
    onSuccess: async () => {
      setRescheduleAppointment(null);
      setSelectedAppointment(null);
      await queryClient.invalidateQueries({ queryKey: ['appointments'] });
    },
    onError: (error) => Alert.alert('Não foi possível remarcar', (error as Error).message),
  });

  function confirmReschedule(item: Appointment, startsAt: Date) {
    const description = `${formatDayLabel(localDateString(startsAt, timezone), timezone, 'long')} às ${localClock(startsAt, timezone)}`;
    Alert.alert('Confirmar remanejamento', `Mover ${item.pet.name} para ${description}?`, [
      { text: 'Manter horário', style: 'cancel' },
      { text: 'Confirmar', onPress: () => rescheduleMutation.mutate({ item, startsAt }) },
    ]);
  }

  function onDrop(itemId: string, deltaY: number) {
    const item = activeAppointments.find(entry => entry.id === itemId);
    if (!item || Math.abs(deltaY) < 8) return;
    const currentDate = localDateString(new Date(item.startsAt), timezone);
    const rawMinute = localMinutes(new Date(item.startsAt), timezone) + (deltaY / DAY_SCALE);
    const slot = settings.data?.slotMinutes ?? 15;
    const intervals = settings.data?.hours.filter(hour => hour.weekday === weekdayIndex(currentDate)) ?? [];
    const validStarts = intervals.flatMap(interval => {
      const values: number[] = [];
      for (let minute = interval.startMinute; minute + item.durationSnapshot <= interval.endMinute; minute += slot) values.push(minute);
      return values;
    });
    if (!validStarts.length) { Alert.alert('Sem horários válidos', 'Não há um horário de início válido para esse serviço neste dia.'); return; }
    const snapped = validStarts.reduce((best, value) => Math.abs(value - rawMinute) < Math.abs(best - rawMinute) ? value : best);
    const hh = String(Math.floor(snapped / 60)).padStart(2, '0');
    const mm = String(snapped % 60).padStart(2, '0');
    confirmReschedule(item, localDateTimeToUtc(currentDate, `${hh}:${mm}`, timezone));
  }

  function stepDate(days: number) { setSelectedDate(value => addLocalDays(value, days)); }

  if (settings.isLoading) return <View style={styles.center}><ActivityIndicator color="#087F72" /></View>;
  if (settings.isError || !settings.data) return <View style={styles.center}><Text style={styles.errorText}>{(settings.error as Error | null)?.message ?? 'Configure o expediente para abrir a agenda.'}</Text><Pressable onPress={() => void settings.refetch()} style={styles.secondaryButton}><Text style={styles.secondaryText}>Tentar novamente</Text></Pressable></View>;

  const title = viewMode === 'DAY' ? formatDayLabel(selectedDate, timezone, 'long') : `Semana de ${formatDayLabel(weekStart, timezone, 'long')}`;
  const days = Array.from({ length: 7 }, (_, index) => addLocalDays(weekStart, index));

  return <View style={styles.screen}>
    <View style={styles.header}>
      <View style={styles.headerTitle}><Text style={styles.brand}>PET-SOS</Text><Text style={styles.subtitle}>Agenda do petshop</Text></View>
      <Pressable onPress={onLogout} accessibilityRole="button" accessibilityLabel="Sair"><Text style={styles.headerAction}>Sair</Text></Pressable>
    </View>

    <View style={styles.toolbar}>
      <View style={styles.dateControls}>
        <Pressable onPress={() => stepDate(viewMode === 'DAY' ? -1 : -7)} style={styles.iconButton} accessibilityLabel="Período anterior"><Text style={styles.iconText}>‹</Text></Pressable>
        <Pressable onPress={() => setSelectedDate(localDateString(new Date(), timezone))} style={styles.todayButton}><Text style={styles.todayText}>Hoje</Text></Pressable>
        <Pressable onPress={() => stepDate(viewMode === 'DAY' ? 1 : 7)} style={styles.iconButton} accessibilityLabel="Próximo período"><Text style={styles.iconText}>›</Text></Pressable>
      </View>
      <Text numberOfLines={1} style={styles.rangeTitle}>{title}</Text>
      <View style={styles.modeSwitch}>
        {(['DAY', 'WEEK'] as const).map(mode => <Pressable key={mode} onPress={() => setViewMode(mode)} style={[styles.modeButton, viewMode === mode && styles.modeButtonActive]}><Text style={[styles.modeText, viewMode === mode && styles.modeTextActive]}>{mode === 'DAY' ? 'Dia' : 'Semana'}</Text></Pressable>)}
      </View>
    </View>

    <View style={styles.filterGroup}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
        <FilterPill label="Todos os serviços" active={serviceFilter === 'ALL'} onPress={() => setServiceFilter('ALL')} />
        {(services.data ?? []).map(service => <FilterPill key={service.id} label={service.name} active={serviceFilter === service.id} onPress={() => setServiceFilter(service.id)} color={serviceColor(service.code).border} />)}
      </ScrollView>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
        <FilterPill label="Todos" active={stateFilter === 'ALL'} onPress={() => setStateFilter('ALL')} />
        {(['SCHEDULED', 'PENDING', 'COMPLETED'] as const).map(state => <FilterPill key={state} label={STATE_LABEL[state]} active={stateFilter === state} onPress={() => setStateFilter(state)} />)}
      </ScrollView>
    </View>

    <View style={styles.legend}>
      <Text style={styles.legendTitle}>Serviços</Text>
      {(['BATH', 'GROOM', 'BATH_GROOM'] as const).map(code => { const color = serviceColor(code); return <View key={code} style={styles.legendItem}><View style={[styles.legendDot, { backgroundColor: color.border }]} /><Text style={styles.legendText}>{color.label}</Text></View>; })}
      <Text style={styles.legendHint}>Segure e arraste um post-it para outro horário</Text>
    </View>

    <View style={styles.boardBody}>
      {appointments.isLoading ? <View style={styles.center}><ActivityIndicator color="#087F72" /></View> : appointments.isError ? <View style={styles.center}><Text style={styles.errorText}>{(appointments.error as Error).message}</Text><Pressable onPress={() => void appointments.refetch()} style={styles.secondaryButton}><Text style={styles.secondaryText}>Atualizar agenda</Text></Pressable></View> : viewMode === 'DAY' ? <DayTimeline
        date={selectedDate} timezone={timezone} settings={settings.data} appointments={activeAppointments.filter(item => localDateString(new Date(item.startsAt), timezone) === selectedDate)}
        onOpen={setSelectedAppointment} onDrop={onDrop} /> : <WeekOverview
        days={days} timezone={timezone} appointments={activeAppointments} onOpen={setSelectedAppointment} onSelectDay={date => { setSelectedDate(date); setViewMode('DAY'); }} />}
    </View>

    <Pressable style={styles.newButton} onPress={() => setShowNewAppointment(true)} accessibilityRole="button"><Text style={styles.newButtonText}>＋ Novo atendimento</Text></Pressable>

    <AppointmentDetails item={selectedAppointment} timezone={timezone} busy={rescheduleMutation.isPending} onClose={() => setSelectedAppointment(null)} onReschedule={() => { setRescheduleAppointment(selectedAppointment); setSelectedAppointment(null); }} />
    <RescheduleForm item={rescheduleAppointment} timezone={timezone} busy={rescheduleMutation.isPending} onClose={() => setRescheduleAppointment(null)} onSave={startsAt => rescheduleAppointment && confirmReschedule(rescheduleAppointment, startsAt)} />
    <NewAppointmentSheet visible={showNewAppointment} date={selectedDate} timezone={timezone} onClose={() => setShowNewAppointment(false)} onSaved={async () => { setShowNewAppointment(false); await queryClient.invalidateQueries({ queryKey: ['appointments'] }); }} />
  </View>;
}

function FilterPill({ label, active, onPress, color }: { label: string; active: boolean; onPress: () => void; color?: string }) {
  return <Pressable onPress={onPress} style={[styles.filterPill, active && styles.filterPillActive, color && { borderColor: color }]}><Text style={[styles.filterText, active && styles.filterTextActive]}>{label}</Text></Pressable>;
}

function DayTimeline({ date, timezone, settings, appointments, onOpen, onDrop }: {
  date: string; timezone: string; settings: ScheduleSettings; appointments: Appointment[];
  onOpen: (item: Appointment) => void; onDrop: (id: string, deltaY: number) => void;
}) {
  const weekday = weekdayIndex(date);
  const hours = settings.hours.filter(item => item.weekday === weekday).sort((a, b) => a.startMinute - b.startMinute);
  const stations = settings.stations.filter(item => item.active);
  if (!hours.length) return <View style={styles.emptyBoard}><Text style={styles.emptyTitle}>Sem expediente neste dia</Text><Text style={styles.subtitle}>Escolha outro dia ou ajuste o expediente nas configurações.</Text></View>;
  const firstMinute = Math.min(...hours.map(item => item.startMinute));
  const lastMinute = Math.max(...hours.map(item => item.endMinute));
  const totalHeight = (lastMinute - firstMinute) * DAY_SCALE;
  const firstTick = Math.ceil(firstMinute / 60) * 60;
  const ticks = Array.from({ length: Math.floor((lastMinute - firstTick) / 60) + 1 }, (_, index) => firstTick + index * 60).filter(value => value <= lastMinute);

  return <ScrollView style={styles.timelineScroll} contentContainerStyle={styles.timelineContent} nestedScrollEnabled>
    <View style={styles.timelineRow}>
      <View style={[styles.timeAxis, { height: totalHeight }]}>{ticks.map(minute => <Text key={minute} style={[styles.hourLabel, { top: (minute - firstMinute) * DAY_SCALE - 8 }]}>{`${String(Math.floor(minute / 60)).padStart(2, '0')}:00`}</Text>)}</View>
      <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.lanes}>
        {stations.map(station => {
          const items = appointments.filter(item => item.stationId === station.id);
          return <View key={station.id} style={[styles.lane, { height: totalHeight }]}>
            <View style={styles.laneHeader}><Text style={styles.laneTitle}>{station.name}</Text></View>
            {ticks.map(minute => <View key={minute} pointerEvents="none" style={[styles.gridLine, { top: (minute - firstMinute) * DAY_SCALE }]} />)}
            {hours.map(interval => <View key={`${interval.startMinute}-${interval.endMinute}`} pointerEvents="none" style={[styles.openInterval, { top: (interval.startMinute - firstMinute) * DAY_SCALE, height: (interval.endMinute - interval.startMinute) * DAY_SCALE }]} />)}
            {items.map(item => <DraggablePostIt key={item.id} item={item} timezone={timezone} top={(localMinutes(new Date(item.startsAt), timezone) - firstMinute) * DAY_SCALE} height={Math.max(item.durationSnapshot * DAY_SCALE, 34)} onPress={() => onOpen(item)} onDrop={onDrop} />)}
          </View>;
        })}
      </ScrollView>
    </View>
  </ScrollView>;
}

function DraggablePostIt({ item, timezone, top, height, onPress, onDrop }: {
  item: Appointment; timezone: string; top: number; height: number; onPress: () => void; onDrop: (id: string, deltaY: number) => void;
}) {
  const translationY = useSharedValue(0);
  const visual = useAnimatedStyle(() => ({ transform: [{ translateY: translationY.value }], zIndex: translationY.value === 0 ? 1 : 20, elevation: translationY.value === 0 ? 1 : 10 }));
  const pan = useMemo(() => Gesture.Pan()
    .activateAfterLongPress(250)
    .onUpdate(event => { translationY.value = event.translationY; })
    .onEnd(event => { if (Math.abs(event.translationY) > 8) scheduleOnRN(onDrop, item.id, event.translationY); })
    .onFinalize(() => { translationY.value = withSpring(0); }), [item.id, onDrop, translationY]);
  const color = serviceColor(item.service.code);
  const state = appointmentState(item);
  return <GestureDetector gesture={pan}><Animated.View style={[styles.postItPosition, { top, height: Math.max(height - 2, 32) }, visual]}>
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${item.pet.name}, ${item.service.name}, ${localClock(new Date(item.startsAt), timezone)}. Toque para detalhes ou segure para mover.`} style={[styles.postIt, { backgroundColor: color.background, borderLeftColor: color.border }]}>
      <View style={styles.postItTop}><Text style={styles.postItTime}>{localClock(new Date(item.startsAt), timezone)}</Text><Text style={styles.postItState}>{STATE_LABEL[state]}</Text></View>
      <Text numberOfLines={1} style={styles.postItPet}>{item.pet.name} · {item.service.name}</Text>
      <Text numberOfLines={1} style={styles.postItCustomer}>{item.customer.name}</Text>
    </Pressable>
  </Animated.View></GestureDetector>;
}

function WeekOverview({ days, timezone, appointments, onOpen, onSelectDay }: {
  days: string[]; timezone: string; appointments: Appointment[]; onOpen: (item: Appointment) => void; onSelectDay: (date: string) => void;
}) {
  return <ScrollView horizontal style={styles.weekScroll} contentContainerStyle={styles.weekRow} showsHorizontalScrollIndicator>
    {days.map(date => {
      const dayItems = appointments.filter(item => localDateString(new Date(item.startsAt), timezone) === date).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return <View key={date} style={styles.weekDay}>
        <Pressable onPress={() => onSelectDay(date)} style={styles.weekDayHeader}><Text style={styles.weekDayLabel}>{formatDayLabel(date, timezone, 'short')}</Text><Text style={styles.weekDayCount}>{dayItems.length} atend.</Text></Pressable>
        <ScrollView nestedScrollEnabled contentContainerStyle={styles.weekDayItems}>
          {dayItems.length ? dayItems.map(item => {
            const color = serviceColor(item.service.code);
            return <Pressable key={item.id} onPress={() => onOpen(item)} style={[styles.weekPostIt, { backgroundColor: color.background, borderLeftColor: color.border }]}>
              <Text style={styles.weekPostItTime}>{localClock(new Date(item.startsAt), timezone)} · {STATE_LABEL[appointmentState(item)]}</Text>
              <Text numberOfLines={1} style={styles.weekPostItPet}>{item.pet.name}</Text>
              <Text numberOfLines={1} style={styles.weekPostItDetail}>{item.service.name}</Text>
              <Text numberOfLines={1} style={styles.weekPostItDetail}>{item.customer.name}</Text>
            </Pressable>;
          }) : <Pressable onPress={() => onSelectDay(date)} style={styles.weekEmpty}><Text style={styles.weekEmptyText}>＋ livre</Text></Pressable>}
        </ScrollView>
      </View>;
    })}
  </ScrollView>;
}

function AppointmentDetails({ item, timezone, busy, onClose, onReschedule }: {
  item: Appointment | null; timezone: string; busy: boolean; onClose: () => void; onReschedule: () => void;
}) {
  return <Modal visible={!!item} transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.modalBackdrop}><View style={styles.sheet}>
      <View style={styles.sheetHandle} />
      <View style={styles.sheetHeader}><Text style={styles.sheetTitle}>Detalhes do post-it</Text><Pressable onPress={onClose}><Text style={styles.closeText}>Fechar</Text></Pressable></View>
      {item && <>
        <View style={[styles.detailAccent, { backgroundColor: serviceColor(item.service.code).background, borderLeftColor: serviceColor(item.service.code).border }]}><Text style={styles.detailPet}>{item.pet.name}</Text><Text style={styles.detailService}>{item.service.name}</Text></View>
        <DetailRow label="Cliente" value={item.customer.name} />
        {item.customer.phone ? <DetailRow label="Telefone" value={item.customer.phone} /> : null}
        <DetailRow label="Data" value={formatDayLabel(localDateString(new Date(item.startsAt), timezone), timezone, 'long')} />
        <DetailRow label="Horário" value={`${localClock(new Date(item.startsAt), timezone)}–${localClock(new Date(item.endsAt), timezone)}`} />
        <DetailRow label="Estado" value={STATE_LABEL[appointmentState(item)]} />
        <Pressable style={styles.primaryButton} disabled={busy || appointmentState(item) === 'COMPLETED'} onPress={onReschedule}><Text style={styles.primaryText}>{busy ? 'Salvando…' : 'Remarcar horário'}</Text></Pressable>
        <Text style={styles.sheetHint}>Para encaixar visualmente, feche os detalhes, segure o post-it e arraste-o verticalmente. A API valida a vaga antes de salvar.</Text>
      </>}
    </View></View>
  </Modal>;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return <View style={styles.detailRow}><Text style={styles.detailLabel}>{label}</Text><Text style={styles.detailValue}>{value}</Text></View>;
}

function RescheduleForm({ item, timezone, busy, onClose, onSave }: {
  item: Appointment | null; timezone: string; busy: boolean; onClose: () => void; onSave: (startsAt: Date) => void;
}) {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState('');
  const open = (next: Appointment | null) => {
    if (next) { setDate(localDateString(new Date(next.startsAt), timezone)); setTime(localClock(new Date(next.startsAt), timezone)); setError(''); }
  };
  const visible = !!item;
  useEffect(() => { open(item); }, [item?.id]);
  function submit() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) { setError('Use a data AAAA-MM-DD e horário HH:MM.'); return; }
    try { onSave(localDateTimeToUtc(date, time, timezone)); }
    catch { setError('Confira a data e o fuso configurado.'); }
  }
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.modalBackdrop}><View style={styles.sheet}>
      <View style={styles.sheetHandle} /><View style={styles.sheetHeader}><Text style={styles.sheetTitle}>Remarcar por formulário</Text><Pressable onPress={onClose}><Text style={styles.closeText}>Fechar</Text></Pressable></View>
      <Text style={styles.formLabel}>Data local</Text><TextInput value={date} onChangeText={setDate} placeholder="AAAA-MM-DD" keyboardType="numbers-and-punctuation" style={styles.formInput} />
      <Text style={styles.formLabel}>Novo horário</Text><TextInput value={time} onChangeText={setTime} placeholder="HH:MM" keyboardType="numbers-and-punctuation" style={styles.formInput} />
      {!!error && <Text style={styles.errorText}>{error}</Text>}
      <Text style={styles.sheetHint}>O servidor confere duração, expediente, estação, bloqueios e conflitos antes de confirmar.</Text>
      <Pressable style={styles.primaryButton} onPress={submit} disabled={busy || !item}><Text style={styles.primaryText}>{busy ? 'Salvando…' : 'Pré-visualizar e confirmar'}</Text></Pressable>
    </View></View>
  </Modal>;
}

function NewAppointmentSheet({ visible, date, timezone, onClose, onSaved }: {
  visible: boolean; date: string; timezone: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [customerId, setCustomerId] = useState('');
  const [petId, setPetId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [bookingDate, setBookingDate] = useState(date);
  const [chosenSlot, setChosenSlot] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (visible) { setBookingDate(date); setChosenSlot(''); setError(''); }
  }, [visible, date]);
  const queryClient = useQueryClient();
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers'), enabled: visible });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services'), enabled: visible });
  const pets = useQuery({ queryKey: ['pets', customerId], queryFn: () => api<Pet[]>(`/pets?customerId=${customerId}`), enabled: visible && !!customerId });
  const available = useQuery({
    queryKey: ['availability', serviceId, bookingDate],
    queryFn: () => api<{ slots: Array<{ startsAt: string; endsAt: string }> }>(`/availability?serviceId=${serviceId}&date=${bookingDate}`),
    enabled: visible && !!serviceId && /^\d{4}-\d{2}-\d{2}$/.test(bookingDate),
  });
  const create = useMutation({
    mutationFn: () => api<Appointment>('/appointments', {
      method: 'POST', headers: { 'idempotency-key': `admin-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` },
      body: JSON.stringify({ customerId, petId, serviceId, startsAt: chosenSlot }),
    }),
    onSuccess: async () => { setError(''); await onSaved(); await queryClient.invalidateQueries({ queryKey: ['appointments'] }); },
    onError: err => { setError((err as Error).message); void available.refetch(); },
  });

  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={styles.modalBackdrop}><View style={[styles.sheet, styles.newSheet]}>
      <View style={styles.sheetHandle} /><View style={styles.sheetHeader}><Text style={styles.sheetTitle}>Novo atendimento</Text><Pressable onPress={onClose}><Text style={styles.closeText}>Fechar</Text></Pressable></View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.formContent}>
        <ChoiceGroup label="Cliente" items={customers.data?.map(x => ({ id: x.id, label: x.name })) ?? []} selectedId={customerId} onChoose={id => { setCustomerId(id); setPetId(''); }} loading={customers.isLoading} />
        {customerId ? <ChoiceGroup label="Pet" items={pets.data?.map(x => ({ id: x.id, label: x.name })) ?? []} selectedId={petId} onChoose={setPetId} loading={pets.isLoading} /> : null}
        <ChoiceGroup label="Serviço" items={services.data?.map(x => ({ id: x.id, label: x.name })) ?? []} selectedId={serviceId} onChoose={id => { setServiceId(id); setChosenSlot(''); }} loading={services.isLoading} />
        <Text style={styles.formLabel}>Data local ({timezone})</Text><TextInput style={styles.formInput} value={bookingDate} onChangeText={value => { setBookingDate(value); setChosenSlot(''); }} placeholder="AAAA-MM-DD" keyboardType="numbers-and-punctuation" />
        {available.isLoading ? <ActivityIndicator color="#087F72" /> : null}
        {serviceId && available.data && <View><Text style={styles.formLabel}>Horários livres</Text><View style={styles.choiceWrap}>
          {available.data.slots.map(slot => { const active = chosenSlot === slot.startsAt; return <Pressable key={slot.startsAt} onPress={() => setChosenSlot(slot.startsAt)} style={[styles.choiceChip, active && styles.choiceChipActive]}><Text style={[styles.choiceText, active && styles.choiceTextActive]}>{localClock(new Date(slot.startsAt), timezone)}</Text></Pressable>; })}
          {!available.data.slots.length && <Text style={styles.sheetHint}>Nenhum horário livre nesta data.</Text>}
        </View></View>}
        {!!error && <Text style={styles.errorText}>{error}</Text>}
        <Pressable style={[styles.primaryButton, (!customerId || !petId || !serviceId || !chosenSlot) && styles.disabledButton]} disabled={!customerId || !petId || !serviceId || !chosenSlot || create.isPending} onPress={() => create.mutate()}><Text style={styles.primaryText}>{create.isPending ? 'Confirmando…' : 'Confirmar atendimento'}</Text></Pressable>
      </ScrollView>
    </View></View>
  </Modal>;
}

function ChoiceGroup({ label, items, selectedId, onChoose, loading }: {
  label: string; items: Array<{ id: string; label: string }>; selectedId: string; onChoose: (id: string) => void; loading: boolean;
}) {
  return <View><Text style={styles.formLabel}>{label}</Text>{loading ? <ActivityIndicator color="#087F72" /> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choiceWrap}>
    {items.map(item => <Pressable key={item.id} onPress={() => onChoose(item.id)} style={[styles.choiceChip, selectedId === item.id && styles.choiceChipActive]}><Text style={[styles.choiceText, selectedId === item.id && styles.choiceTextActive]}>{item.label}</Text></Pressable>)}
    {!items.length && !loading ? <Text style={styles.sheetHint}>Nenhum item cadastrado.</Text> : null}
  </ScrollView>}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F4F7F6' }, center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 14 },
  header: { backgroundColor: '#FFFFFF', paddingHorizontal: 18, paddingTop: 12, paddingBottom: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#E6ECE9' },
  headerTitle: { gap: 2 }, brand: { color: '#087F72', fontSize: 23, fontWeight: '800' }, subtitle: { color: '#65736F', fontSize: 13 }, headerAction: { color: '#087F72', fontWeight: '700', padding: 10 },
  toolbar: { paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }, dateControls: { flexDirection: 'row', alignItems: 'center', gap: 4 }, iconButton: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#E5EFEC' }, iconText: { color: '#23544B', fontSize: 26, lineHeight: 28 }, todayButton: { borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: '#FFFFFF' }, todayText: { fontSize: 12, color: '#30534D', fontWeight: '700' }, rangeTitle: { flex: 1, fontSize: 13, fontWeight: '700', color: '#253A35', textAlign: 'center', textTransform: 'capitalize' },
  modeSwitch: { flexDirection: 'row', backgroundColor: '#E5EFEC', padding: 3, borderRadius: 10 }, modeButton: { paddingHorizontal: 8, paddingVertical: 7, borderRadius: 8 }, modeButtonActive: { backgroundColor: '#087F72' }, modeText: { fontSize: 11, color: '#47625C', fontWeight: '600' }, modeTextActive: { color: '#FFFFFF' },
  filterGroup: { gap: 4 }, filterScroll: { paddingHorizontal: 12, gap: 6, paddingVertical: 3 }, filterPill: { borderRadius: 20, borderWidth: 1, borderColor: '#D8E3DF', backgroundColor: '#FFFFFF', paddingHorizontal: 11, paddingVertical: 6 }, filterPillActive: { backgroundColor: '#DDF1EC', borderColor: '#087F72' }, filterText: { color: '#52645F', fontSize: 11 }, filterTextActive: { color: '#075E55', fontWeight: '700' },
  legend: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 5, paddingHorizontal: 15, paddingVertical: 7 }, legendTitle: { color: '#596A65', fontSize: 10, fontWeight: '700' }, legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 }, legendDot: { width: 8, height: 8, borderRadius: 5 }, legendText: { fontSize: 10, color: '#586A64' }, legendHint: { flexBasis: '100%', fontSize: 10, color: '#73817D' },
  boardBody: { flex: 1, borderTopWidth: 1, borderTopColor: '#E1E8E5' }, timelineScroll: { flex: 1 }, timelineContent: { paddingBottom: 24 }, timelineRow: { flexDirection: 'row', alignItems: 'flex-start' }, timeAxis: { width: 48, position: 'relative' }, hourLabel: { position: 'absolute', right: 6, width: 40, textAlign: 'right', color: '#65746F', fontSize: 10 }, lanes: { flexDirection: 'row', gap: 8, paddingRight: 12, paddingTop: 28 }, lane: { width: 220, position: 'relative', overflow: 'visible', backgroundColor: '#F0F3F2', borderRadius: 12, borderWidth: 1, borderColor: '#E0E7E4' }, laneHeader: { position: 'absolute', top: -28, height: 24, left: 0, right: 0, justifyContent: 'center', paddingHorizontal: 8 }, laneTitle: { color: '#52645F', fontWeight: '700', fontSize: 11 }, gridLine: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: '#D8E1DD' }, openInterval: { position: 'absolute', left: 1, right: 1, backgroundColor: 'rgba(255,255,255,0.52)', borderRadius: 2 }, postItPosition: { position: 'absolute', left: 3, right: 3 }, postIt: { flex: 1, borderLeftWidth: 4, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 5, overflow: 'hidden', borderTopWidth: 1, borderTopColor: 'rgba(40,70,60,.08)', borderRightWidth: 1, borderRightColor: 'rgba(40,70,60,.08)', borderBottomWidth: 1, borderBottomColor: 'rgba(40,70,60,.08)' }, postItTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 4 }, postItTime: { color: '#294039', fontSize: 10, fontWeight: '800' }, postItState: { color: '#40584F', fontSize: 8, fontWeight: '700' }, postItPet: { marginTop: 3, color: '#1F302B', fontSize: 11, fontWeight: '800' }, postItCustomer: { marginTop: 1, color: '#53655F', fontSize: 9 },
  emptyBoard: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 8 }, emptyTitle: { color: '#243A34', fontSize: 19, fontWeight: '800', textAlign: 'center' }, errorText: { color: '#A32F2A', textAlign: 'center', fontSize: 13 }, secondaryButton: { padding: 12, backgroundColor: '#E2F0EC', borderRadius: 10 }, secondaryText: { color: '#08675E', fontWeight: '700' },
  weekScroll: { flex: 1 }, weekRow: { padding: 10, gap: 8, alignItems: 'stretch' }, weekDay: { width: 178, backgroundColor: '#FFFFFF', borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#E1E8E5' }, weekDayHeader: { minHeight: 54, paddingHorizontal: 11, paddingVertical: 8, backgroundColor: '#EAF3F0', borderBottomWidth: 1, borderBottomColor: '#DFE8E4' }, weekDayLabel: { textTransform: 'capitalize', color: '#25463E', fontSize: 13, fontWeight: '800' }, weekDayCount: { color: '#64746F', fontSize: 10, marginTop: 3 }, weekDayItems: { padding: 7, gap: 6 }, weekPostIt: { borderLeftWidth: 4, borderRadius: 7, padding: 7, minHeight: 62 }, weekPostItTime: { color: '#425650', fontSize: 9, fontWeight: '800' }, weekPostItPet: { color: '#253630', fontSize: 11, fontWeight: '800', marginTop: 3 }, weekPostItDetail: { color: '#5C6C67', fontSize: 9, marginTop: 2 }, weekEmpty: { minHeight: 55, alignItems: 'center', justifyContent: 'center' }, weekEmptyText: { color: '#91A09A', fontSize: 11 },
  newButton: { marginHorizontal: 14, marginBottom: 10, minHeight: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: '#087F72', borderRadius: 13, elevation: 2 }, newButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(16,34,29,0.42)' }, sheet: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 24, gap: 14 }, newSheet: { maxHeight: '92%' }, sheetHandle: { width: 42, height: 4, borderRadius: 3, backgroundColor: '#CDD8D4', alignSelf: 'center', marginBottom: 1 }, sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, sheetTitle: { color: '#233A33', fontSize: 19, fontWeight: '800' }, closeText: { color: '#087F72', fontWeight: '700', padding: 7 }, detailAccent: { borderLeftWidth: 5, borderRadius: 9, padding: 12 }, detailPet: { color: '#20362F', fontSize: 19, fontWeight: '800' }, detailService: { color: '#52635E', marginTop: 3 }, detailRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 }, detailLabel: { color: '#6B7A75', fontSize: 13 }, detailValue: { flex: 1, textAlign: 'right', color: '#253A34', fontSize: 13, fontWeight: '700' }, primaryButton: { minHeight: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: '#087F72', borderRadius: 12, paddingHorizontal: 16, marginTop: 4 }, primaryText: { color: '#FFFFFF', fontWeight: '800' }, disabledButton: { opacity: 0.45 }, sheetHint: { color: '#687873', fontSize: 11, lineHeight: 16 }, formLabel: { color: '#52635E', fontSize: 12, fontWeight: '700', marginTop: 2, marginBottom: 5 }, formInput: { backgroundColor: '#F7F9F8', borderWidth: 1, borderColor: '#DAE4E0', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, color: '#253A34', fontSize: 14 }, formContent: { gap: 13, paddingBottom: 12 }, choiceWrap: { gap: 7, paddingVertical: 3, flexDirection: 'row', flexWrap: 'wrap' }, choiceChip: { paddingHorizontal: 11, paddingVertical: 8, borderRadius: 18, borderWidth: 1, borderColor: '#D8E3DF', backgroundColor: '#F8FAF9' }, choiceChipActive: { backgroundColor: '#DDF1EC', borderColor: '#087F72' }, choiceText: { color: '#4F625C', fontSize: 11, fontWeight: '600' }, choiceTextActive: { color: '#075E55', fontWeight: '800' },
});
