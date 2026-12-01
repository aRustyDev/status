import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
import {render,screen,waitFor,within} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {ApiError} from '@better-forge/ui'
import {beforeEach,describe,expect,it,vi} from 'vitest'
import {api} from '../api/client'
import {CapabilitiesContext, type Capabilities} from '../capabilities'
import CloudflareActions from './CloudflareActions'
import { MemoryRouter } from 'react-router-dom'
vi.mock('../api/client',()=>({api:{get:vi.fn(),post:vi.fn(),patch:vi.fn(),delete:vi.fn()}}))
const checkId='00000000-0000-4000-8000-000000000001'
const action={id:'00000000-0000-4000-8000-000000000002',name:'Recover',endpointId:'approved',vaultId:1,secretId:2,enabled:1,version:3,checkIds:[checkId],triggerStatus:'down'}
function setup(client=new QueryClient({defaultOptions:{queries:{retry:false}}}), capabilities: Capabilities={supportedRoutes:['/admin/delivery-history']}, readOnly=false){render(<MemoryRouter><QueryClientProvider client={client}><CapabilitiesContext.Provider value={capabilities}><CloudflareActions readOnly={readOnly} /></CapabilitiesContext.Provider></QueryClientProvider></MemoryRouter>);return userEvent.setup()}
beforeEach(()=>{
 vi.resetAllMocks()
 vi.mocked(api.get).mockImplementation(async path=>{
  if(path==='/admin/actions') return [action]
  if(path==='/admin/actions/destinations') return [{id:'approved',name:'Approved action'}]
  if(path==='/admin/actions/checks') return [{id:checkId,name:'Service',componentId:'component',configVersion:7}]
  if(path==='/admin/vaults') return [{id:1,name:'Operations'}]
  if(path==='/admin/vaults/1/secrets') return [{id:2,name:'Token',type:'value'},{id:3,name:'Login',type:'userpass'}]
  return []
 })
})
describe('Cloudflare actions',()=>{
 it('shows the fallback while disabling all Action mutations for the isolated viewer',async()=>{
  vi.mocked(api.get).mockImplementation(async path=>{
   if(path==='/admin/actions') return [action]
   if(path==='/admin/actions/runs') return [{actionId:action.id,checkId,scheduledAt:1700000000000,status:'down',state:'uncertain',updatedAt:1700000000000}]
   return []
  })
  const user=setup(undefined,{supportedRoutes:[]},true)
  expect(await screen.findByText('Uncertain')).toBeInTheDocument()
  for(const name of ['Add Action','Edit','Delete action Recover']) {
   const button=screen.getByRole('button',{name})
   expect(button).toBeDisabled()
   await user.click(button)
  }
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(api.post).not.toHaveBeenCalled()
  expect(api.patch).not.toHaveBeenCalled()
  expect(api.delete).not.toHaveBeenCalled()
 })
 it('saves only a Vault reference, approved target and monitor trigger',async()=>{
  const user=setup();await user.click(await screen.findByRole('button',{name:'Add Action'}));const form=screen.getByRole('dialog')
  await user.type(within(form).getByLabelText('Action name'),'Recover service')
  await user.selectOptions(await within(form).findByLabelText('Approved action destination'),'approved')
  await user.selectOptions(await within(form).findByLabelText('Vault'),'1')
  expect(await within(form).findByRole('option',{name:'Token'})).toBeInTheDocument()
  expect(within(form).queryByRole('option',{name:'Login'})).not.toBeInTheDocument()
  await user.selectOptions(within(form).getByLabelText('Secure Value secret'),'2')
  await user.selectOptions(within(form).getByLabelText('Trigger on'),'degraded')
  await user.click(await within(form).findByRole('checkbox',{name:'Service'}))
  vi.mocked(api.post).mockResolvedValueOnce({})
  await user.click(within(form).getByRole('button',{name:'Create Action'}))
  await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/admin/actions',{name:'Recover service',endpointId:'approved',vaultId:1,secretId:2,enabled:true,checkIds:[checkId],checkSnapshots:[{id:checkId,componentId:'component',configVersion:7}],triggerStatus:'degraded'}))
 })
 it('deletes only the displayed version and offers no manual execution',async()=>{
  const user=setup();await screen.findByText('Recover')
  expect(screen.queryByRole('button',{name:/test|run now/i})).not.toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Delete action Recover'}));vi.mocked(api.delete).mockResolvedValueOnce(undefined)
  await user.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Delete'}))
  await waitFor(()=>expect(api.delete).toHaveBeenCalledWith(`/admin/actions/${action.id}`,{version:3}))
 })
 it('shows the approved destination and links to action history', async () => {
  setup()
  expect(await screen.findByText('HTTP POST · Approved action')).toBeInTheDocument()
  expect(screen.getByRole('link', {name:'Run history'})).toHaveAttribute('href', '/admin/delivery-history?tab=actions')
 })
 it('hides action history when the route is unavailable', async () => {
  setup(undefined, {supportedRoutes:[]})
  expect(await screen.findByText('HTTP POST · Approved action')).toBeInTheDocument()
  expect(screen.queryByRole('link', {name:'Run history'})).not.toBeInTheDocument()
 })
 it('shows recent unsuccessful runs when delivery history is unavailable', async () => {
  const secondCheckId='00000000-0000-4000-8000-000000000003'
  vi.mocked(api.get).mockImplementation(async path => {
   if (path === '/admin/actions') return [action]
   if (path === '/admin/actions/destinations') return [{id:'approved',name:'Approved action'}]
   if (path === '/admin/actions/checks') return [
    {id:checkId,name:'API monitor',componentId:'api-component',configVersion:1},
    {id:secondCheckId,name:'Database monitor',componentId:'db-component',configVersion:2},
   ]
   if (path === '/admin/actions/runs') return [
    {actionId:action.id,checkId,scheduledAt:1700000000000,status:'down',state:'unavailable',updatedAt:1700000001000},
    {actionId:action.id,checkId:secondCheckId,scheduledAt:1700000010000,status:'up',state:'uncertain',updatedAt:1700000011000},
   ]
   return []
  })
  setup(undefined, {supportedRoutes:[]})
  expect(await screen.findByRole('heading',{name:'Recent action runs'})).toBeInTheDocument()
  const unavailable=(await screen.findByText(/^Unavailable$/)).closest('p')
  const uncertain=screen.getByText(/^Uncertain$/).closest('p')
  expect(unavailable).toHaveTextContent('Recover')
  expect(unavailable).toHaveTextContent('down')
  expect(uncertain).toHaveTextContent('Recover')
  expect(uncertain).toHaveTextContent('up')
  await waitFor(()=>expect(unavailable).toHaveTextContent('API monitor'))
  await waitFor(()=>expect(uncertain).toHaveTextContent('Database monitor'))
  expect(screen.getByText(/external system may have acted/i)).toBeInTheDocument()
  expect(api.get).toHaveBeenCalledWith('/admin/actions/runs')
  expect(screen.queryByRole('button',{name:/retry|run now/i})).not.toBeInTheDocument()
 })
 it('uses delivery history instead of fetching fallback runs when supported', async () => {
  setup()
  expect(await screen.findByRole('link',{name:'Run history'})).toBeInTheDocument()
  expect(await screen.findByText('HTTP POST · Approved action')).toBeInTheDocument()
  expect(screen.queryByRole('heading',{name:'Recent action runs'})).not.toBeInTheDocument()
  expect(api.get).not.toHaveBeenCalledWith('/admin/actions/runs')
 })
 it('refreshes fallback runs after deleting an action and its history', async () => {
  let deleted=false
  vi.mocked(api.get).mockImplementation(async path => {
   if (path === '/admin/actions') return deleted ? [] : [action]
   if (path === '/admin/actions/destinations') return [{id:'approved',name:'Approved action'}]
   if (path === '/admin/actions/runs') return deleted ? [] : [
    {actionId:action.id,checkId,scheduledAt:1700000000000,status:'down',state:'uncertain',updatedAt:1700000001000},
   ]
   return []
  })
  vi.mocked(api.delete).mockImplementation(async () => { deleted=true })
  const user=setup(undefined, {supportedRoutes:[]})
  expect(await screen.findByText(/^Uncertain$/)).toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Delete action Recover'}))
  await user.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Delete'}))
  expect(await screen.findByText(/No recent action runs/i)).toBeInTheDocument()
  expect(screen.queryByText(/^Uncertain$/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button',{name:'Delete action Recover'})).not.toBeInTheDocument()
  expect(api.delete).toHaveBeenCalledWith(`/admin/actions/${action.id}`,{version:3})
  expect(vi.mocked(api.get).mock.calls.filter(([path])=>path==='/admin/actions/runs')).toHaveLength(2)
 })
 it('reports a loading failure and retries the recent runs request', async () => {
  let fail!: (reason: Error) => void
  const pending = new Promise<unknown>((_, reject) => { fail=reject })
  vi.mocked(api.get).mockImplementation(async path => {
   if (path === '/admin/actions') return [action]
   if (path === '/admin/actions/destinations') return [{id:'approved',name:'Approved action'}]
   if (path === '/admin/actions/runs') return pending
   return []
  })
  const user=setup(undefined, {supportedRoutes:[]})
  expect(await screen.findByText('Loading action runs…')).toBeInTheDocument()
  fail(new Error('Network failed'))
  expect(await screen.findByText('Could not load action runs.')).toBeInTheDocument()
  vi.mocked(api.get).mockImplementation(async path => {
   if (path === '/admin/actions') return [action]
   if (path === '/admin/actions/destinations') return [{id:'approved',name:'Approved action'}]
   if (path === '/admin/actions/runs') return []
   return []
  })
  await user.click(screen.getByRole('button',{name:'Try again'}))
  await waitFor(()=>expect(vi.mocked(api.get).mock.calls.filter(([path])=>path==='/admin/actions/runs')).toHaveLength(2))
  expect(await screen.findByText(/no recent action runs/i)).toBeInTheDocument()
 })
 it('prevents edits and closing while an action save is pending', async () => {
  const user=setup()
  await user.click(await screen.findByRole('button',{name:'Edit'}))
  const form=screen.getByRole('dialog')
  await waitFor(()=>expect(within(form).getByRole('button',{name:'Save Action'})).toBeEnabled())
  let finish!: (value: unknown) => void
  vi.mocked(api.patch).mockReturnValueOnce(new Promise(resolve => { finish=resolve }))
  await user.click(within(form).getByRole('button',{name:'Save Action'}))
  expect(within(form).getByLabelText('Action name')).toBeDisabled()
  expect(within(form).getByRole('button',{name:'Cancel'})).toBeDisabled()
  expect(within(form).getByRole('button',{name:'Save Action'})).toBeDisabled()
  finish({})
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
 })
 it('keeps the selected monitor snapshot if choices refresh while editing',async()=>{
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}}),user=setup(client)
  await user.click(await screen.findByRole('button',{name:'Edit'}));const form=screen.getByRole('dialog')
  await waitFor(()=>expect(within(form).getByRole('checkbox',{name:'Service'})).toBeChecked())
  await waitFor(()=>expect(within(form).getByRole('button',{name:'Save Action'})).toBeEnabled())
  client.setQueryData(['worker-action-checks'],[{id:checkId,name:'Moved service',componentId:'other',configVersion:8}])
  await within(form).findByRole('checkbox',{name:'Moved service'})
  vi.mocked(api.patch).mockRejectedValueOnce(new Error('Conflict'))
  await user.click(within(form).getByRole('button',{name:'Save Action'}))
  await waitFor(()=>expect(api.patch).toHaveBeenCalledWith(`/admin/actions/${action.id}`,expect.objectContaining({version:3,checkIds:[checkId],checkSnapshots:[{id:checkId,componentId:'component',configVersion:7}]})))
  expect(await within(form).findByRole('alert')).toHaveTextContent('Could not save action')
 })
 it.each([
  {error:new ApiError('Monitor choices are out of date. Refresh the page and try again.',409),expected:'Monitor choices are out of date. Refresh the page and try again.'},
  {error:new ApiError('private provider details',409),expected:'Could not save action.'},
  {error:new ApiError('Monitor choices are out of date. Refresh the page and try again.',500),expected:'Could not save action.'},
 ])('shows only the known refresh conflict',async({error,expected})=>{
  const user=setup();await user.click(await screen.findByRole('button',{name:'Edit'}));const form=screen.getByRole('dialog')
  await waitFor(()=>expect(within(form).getByRole('button',{name:'Save Action'})).toBeEnabled())
  vi.mocked(api.patch).mockRejectedValueOnce(error)
  await user.click(within(form).getByRole('button',{name:'Save Action'}))
  expect(await within(form).findByRole('alert')).toHaveTextContent(expected)
  expect(within(form).getByRole('alert')).not.toHaveTextContent('private provider details')
 })
})
