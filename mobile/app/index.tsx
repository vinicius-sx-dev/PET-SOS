import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { api, login, logout, session } from '../src/api';
import { AgendaBoard } from '../src/features/agenda/AgendaBoard';

type Appointment = { id: string; startsAt: string; endsAt: string; status: string | null; cancelledAt: string | null; pet: { name: string }; customer: { name: string }; service: { name: string } };

export default function Home() {
  const [auth, setAuth] = useState<Awaited<ReturnType<typeof session>>>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => { void session().then(setAuth).finally(() => setLoading(false)); }, []);
  const appointments = useQuery({ queryKey: ['appointments'], queryFn: () => api<Appointment[]>('/appointments'), enabled: auth?.user.role === 'CUSTOMER', refetchInterval: 60_000 });
  if (loading) return <View style={styles.center}><ActivityIndicator color="#087F72" /></View>;
  if (!auth) return <View style={styles.login}><Text style={styles.brand}>PET-SOS</Text><Text style={styles.subtitle}>Agenda e gestão do petshop</Text><TextInput style={styles.input} placeholder="E-mail" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} /><TextInput style={styles.input} placeholder="Senha" secureTextEntry value={password} onChangeText={setPassword} /><Text style={styles.error}>{error}</Text><Pressable style={styles.primary} onPress={() => void login(email, password).then(setAuth).catch(e => setError(e.message))}><Text style={styles.primaryText}>Entrar</Text></Pressable></View>;
  if (auth.user.role !== 'CUSTOMER') return <AgendaBoard onLogout={() => { void logout().then(() => setAuth(null)); }} />;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const rows = appointments.data?.filter(x => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(x.startsAt)) === today) ?? [];
  return <ScrollView style={styles.page} contentContainerStyle={styles.content}><View style={styles.top}><View><Text style={styles.brand}>PET-SOS</Text><Text style={styles.subtitle}>{auth.user.role === 'CUSTOMER' ? 'Meus atendimentos' : 'Agenda de hoje'}</Text></View><Pressable onPress={() => void logout().then(() => setAuth(null))}><Text style={styles.link}>Sair</Text></Pressable></View>{appointments.isLoading ? <ActivityIndicator color="#087F72" /> : appointments.isError ? <Text style={styles.error}>{(appointments.error as Error).message}</Text> : rows.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>Agenda livre por aqui</Text><Text style={styles.subtitle}>Nenhum atendimento para hoje.</Text></View> : rows.map(item => <View style={styles.card} key={item.id}><View style={styles.time}><Text style={styles.timeText}>{new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(item.startsAt))}</Text></View><View style={{ flex: 1 }}><Text style={styles.cardTitle}>{item.pet.name} · {item.service.name}</Text><Text style={styles.cardSub}>{item.customer.name} · {item.cancelledAt ? 'Cancelado' : item.status === 'PENDING' ? 'Pendente' : item.status === 'COMPLETED' ? 'Concluído' : 'Agendado'}</Text></View></View>)}</ScrollView>;
}

const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: '#F5F8F7' }, content: { padding: 24, gap: 14 }, center: { flex: 1, alignItems: 'center', justifyContent: 'center' }, login: { flex: 1, justifyContent: 'center', padding: 28, backgroundColor: '#F5F8F7' }, top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }, brand: { color: '#087F72', fontSize: 30, fontWeight: '800' }, subtitle: { color: '#66736F', fontSize: 15, marginTop: 4 }, input: { backgroundColor: 'white', borderColor: '#DCE5E1', borderWidth: 1, borderRadius: 12, padding: 15, marginTop: 14, fontSize: 16 }, primary: { backgroundColor: '#087F72', borderRadius: 12, padding: 16, alignItems: 'center', marginTop: 12 }, primaryText: { color: 'white', fontWeight: '700', fontSize: 16 }, error: { color: '#B3261E', marginTop: 8 }, link: { color: '#087F72', fontWeight: '700' }, empty: { backgroundColor: 'white', padding: 22, borderRadius: 16, marginTop: 12 }, emptyTitle: { fontSize: 19, fontWeight: '700', color: '#1E2B27' }, card: { backgroundColor: 'white', borderRadius: 14, padding: 16, flexDirection: 'row', gap: 14, alignItems: 'center' }, time: { backgroundColor: '#E1F4EF', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10 }, timeText: { color: '#087F72', fontWeight: '800' }, cardTitle: { color: '#1E2B27', fontSize: 16, fontWeight: '700' }, cardSub: { color: '#66736F', marginTop: 5 } });
