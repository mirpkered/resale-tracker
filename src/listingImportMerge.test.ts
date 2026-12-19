import { describe, expect, it } from 'vitest'
import { mergeListingImport } from './domain'
const fixture = () => ({...mergeListingImport({sourceId:'fixture',title:'DVD',lotId:'haul',category:'DVDs',quantity:2,notes:'Crushed corner'},'Vinted',undefined,'example'), notes:'Crushed corner'})
describe('listing re-import',()=>{
  it('preserves local categorization, quantity, lot, and notes when fields are omitted',()=>{
    const base=fixture()
    const next=mergeListingImport({sourceId:'fixture',title:'Renamed item'},'Vinted',base)
    expect(next).toMatchObject({id:base.id,category:'DVDs',quantity:2,lotId:'haul',title:'Renamed item',notes:'Crushed corner [source:Vinted:fixture]'})
    expect(mergeListingImport({sourceId:'fixture',title:'Renamed item'},'Vinted',next)).toEqual(next)
  })
  it('allows a supplied category and quantity, and deliberate null lot',()=>{
    expect(mergeListingImport({sourceId:'fixture',title:'DVD',category:'Blu-ray',quantity:1,lotId:null},'Vinted',fixture()))
      .toMatchObject({category:'Blu-ray',quantity:1,lotId:null})
  })
  it('uses ordinary defaults for genuinely new records',()=>{
    expect(mergeListingImport({sourceId:'new',title:'DVD'},'Vinted',undefined,'new-id'))
      .toMatchObject({id:'new-id',category:'Other',quantity:1,lotId:null})
  })
})
