import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, UserRound, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api, queryClient } from '../../shared/api/client';
import { ActionLabel, Button } from '../../shared/ui/button';
import { ConfirmButton } from '../../shared/ui/confirm';
import { ListToolbar, Pager } from '../../shared/ui/data-list';
import { Modal } from '../../shared/ui/modal';
import { useClientList } from '../../shared/ui/use-client-list';
import { startToast, toastTask } from '../../shared/ui/notify';
import { EmptyState, ListSkeleton, PageHeader } from '../../shared/ui/states';
import { formatAmount, currencyLabel } from '../../shared/lib/format';

interface Contact {
  id: string;
  type: string;
  name: string;
  phone: string | null;
}
interface ContactDetail extends Contact {
  boughtTotal: string;
  soldTotal: string;
  outstanding: string;
  boughtTotalUsd?: string;
  soldTotalsByCurrency?: Record<string, string>;
  outstandingByCurrency?: Record<string, string>;
  orders: {
    id: string;
    number: number;
    totalSellPrice: string;
    status: string;
    currency?: string;
  }[];
}

export function ContactsPage() {
  const { t } = useTranslation();
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => api<Contact[]>('/contacts') });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [type, setType] = useState('Customer');
  const [typeFilter, setTypeFilter] = useState('all');
  const [editing, setEditing] = useState<Contact | null>(null);
  const [adding, setAdding] = useState(false);
  const textOf = useMemo(
    () => (contact: Contact) => `${contact.name} ${contact.phone ?? ''} ${contact.type}`,
    [],
  );
  const sortFns = useMemo(
    () => ({
      name: (a: Contact, b: Contact) => a.name.localeCompare(b.name),
      nameDesc: (a: Contact, b: Contact) => b.name.localeCompare(a.name),
      type: (a: Contact, b: Contact) => a.type.localeCompare(b.type),
    }),
    [],
  );
  const filtered = (contacts.data ?? []).filter(
    (contact) => typeFilter === 'all' || contact.type === typeFilter,
  );
  const list = useClientList(filtered, textOf, sortFns, 'name');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['contacts'] });
  const create = useMutation({
    mutationFn: () =>
      api('/contacts', { method: 'POST', body: { name, type, phone: phone || null } }),
    onMutate: () => startToast(t('toast.saving')),
    onSuccess: (_data, _vars, note) => {
      note.succeed(t('toast.saved'));
      setName('');
      setPhone('');
      setAdding(false);
      void refresh();
    },
    onError: (error, _vars, note) => note?.fail(error),
  });
  return (
    <section className="mx-auto max-w-6xl">
      <PageHeader title={t('contacts.title')} icon={Users}>
        <Button onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {t('trade.addContact')}
        </Button>
      </PageHeader>
      <Modal open={adding} onOpenChange={setAdding} title={t('trade.addContact')}>
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <input
            className="field"
            placeholder={t('trade.addContact')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
          <input
            className="field"
            placeholder={t('contacts.phone')}
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
          <select className="field" value={type} onChange={(event) => setType(event.target.value)}>
            {['Vendor', 'Customer', 'Both', 'Person'].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <Button type="submit">
              <ActionLabel kind="save" />
            </Button>
            <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
              <ActionLabel kind="cancel" />
            </Button>
          </div>
        </form>
      </Modal>
      <ListToolbar
        query={list.query}
        onQuery={list.setQuery}
        sort={list.sort}
        onSort={list.setSort}
        sorts={[
          { id: 'name', label: t('ledger.nameAsc') },
          { id: 'nameDesc', label: t('ledger.nameDesc') },
          { id: 'type', label: t('trade.status') },
        ]}
        extra={
          <select
            className="field sm:w-36"
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
            aria-label={t('trade.status')}
          >
            <option value="all">{t('common.all')}</option>
            {['Vendor', 'Customer', 'Both', 'Person'].map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        }
      />
      {contacts.isLoading ? (
        <ListSkeleton />
      ) : list.total === 0 ? (
        <EmptyState title={t('contacts.empty')} body={t('contacts.emptyHint')} icon={Users} />
      ) : (
        <ul className="grid gap-2">
          {list.rows.map((contact) => (
            <li key={contact.id} className="panel">
              {editing?.id === contact.id ? (
                <Modal
                  open
                  onOpenChange={(open) => {
                    if (!open) setEditing(null);
                  }}
                  title={t('common.edit')}
                >
                  <form
                    className="grid gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const form = new FormData(event.currentTarget);
                      toastTask(
                        api(`/contacts/${contact.id}`, {
                          method: 'PATCH',
                          body: {
                            name: String(form.get('name')),
                            type: String(form.get('type')),
                            phone: String(form.get('phone') || '') || null,
                          },
                        }).then(() => {
                          setEditing(null);
                          void refresh();
                        }),
                        { loading: t('toast.saving'), success: t('toast.saved') },
                      );
                    }}
                  >
                    <input className="field" name="name" defaultValue={contact.name} required />
                    <input className="field" name="phone" defaultValue={contact.phone ?? ''} />
                    <select className="field" name="type" defaultValue={contact.type}>
                      {[
                        { value: 'Vendor', label: t('contacts.types.vendor') },
                        { value: 'Customer', label: t('contacts.types.customer') },
                        { value: 'Both', label: t('contacts.types.both') },
                        { value: 'Person', label: t('contacts.types.person') },
                      ].map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <div className="flex gap-2">
                      <Button type="submit">
                        <ActionLabel kind="save" />
                      </Button>
                      <Button variant="secondary" onClick={() => setEditing(null)}>
                        <ActionLabel kind="cancel" />
                      </Button>
                    </div>
                  </form>
                </Modal>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <Link to={`/contacts/${contact.id}`}>
                    <p className="font-semibold">{contact.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {t(`contacts.types.${contact.type.toLowerCase()}`, {
                        defaultValue: contact.type,
                      })}
                      {contact.phone ? ` · ${contact.phone}` : ''}
                    </p>
                  </Link>
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={() => setEditing(contact)}>
                      <ActionLabel kind="edit" />
                    </Button>
                    <ConfirmButton
                      label={t('common.remove')}
                      title={t('confirm.title')}
                      body={t('confirm.body')}
                      onConfirm={() =>
                        toastTask(
                          api(`/contacts/${contact.id}/archive`, {
                            method: 'POST',
                            body: {},
                          }).then(refresh),
                          { loading: t('toast.removing'), success: t('toast.removed') },
                        )
                      }
                    />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} onPage={list.setPage} />
    </section>
  );
}

export function ContactDetailPage() {
  const { t } = useTranslation();
  const { contactId } = useParams();
  const contact = useQuery({
    queryKey: ['contact', contactId],
    queryFn: () => api<ContactDetail>(`/contacts/${contactId}`),
    enabled: Boolean(contactId),
  });
  const data = contact.data;
  if (contact.isLoading) return <ListSkeleton rows={3} />;
  if (!data) return <p className="p-4 text-sm text-destructive">{t('common.error')}</p>;
  return (
    <section>
      <PageHeader title={data.name} icon={UserRound} />
      <div className="rounded-2xl bg-card p-4 ring-1 ring-border">
        <p>{data.type}</p>
        <p>
          {t('trade.cost')}: {formatAmount(data.boughtTotalUsd ?? data.boughtTotal)} USD
        </p>
        {Object.entries(data.soldTotalsByCurrency ?? { USD: data.soldTotal }).map(
          ([currency, amount]) => (
            <p key={currency}>
              {t('trade.sellPrice')}: {formatAmount(amount)} {currencyLabel(currency, t)}
            </p>
          ),
        )}
        {Object.entries(data.outstandingByCurrency ?? { USD: data.outstanding }).map(
          ([currency, amount]) => (
            <p key={currency}>
              {t('trade.unpaid', {
                amount: `${formatAmount(amount)} ${currencyLabel(currency, t)}`,
              })}
            </p>
          ),
        )}
      </div>
      <ul className="mt-3 grid gap-2">
        {data.orders.map((order) => (
          <li key={order.id}>
            <Link
              to={`/orders/${order.id}`}
              className="block rounded-xl bg-card p-3 ring-1 ring-border"
            >
              #{order.number} · {formatAmount(order.totalSellPrice)} {order.currency ?? 'USD'} ·{' '}
              {order.status}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
