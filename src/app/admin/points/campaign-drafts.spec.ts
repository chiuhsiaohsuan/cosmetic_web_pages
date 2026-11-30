import { CampaignDrafts } from './campaign-drafts';

describe('unapproved campaign planning', () => {
  function create(){const c=new CampaignDrafts();c.open();c.draft={...c.draft,name:'滿額贈點規劃',minimum:3000,bonus:30,starts:'2026-11-01',ends:'2026-11-30'};return c;}
  it('adds and edits a working draft without changing any effective points rule',()=>{
    const c=create();c.save();expect(c.drafts().length).toBe(1);const row=c.drafts()[0];
    expect(row).toMatchObject({minimum:3000,bonus:30,type:'bonus_points'});
    c.open(row);c.draft.minimum=4000;c.save();expect(c.drafts().length).toBe(1);expect(c.drafts()[0].id).toBe(row.id);expect(c.drafts()[0].minimum).toBe(4000);
  });
  it('free-shipping drafts do not retain a hidden bonus or pretend to grant points',()=>{
    const c=create();c.draft.type='free_shipping';c.save();expect(c.drafts()[0].bonus).toBeNull();expect(c.message()).toContain('尚未發布');
  });
  it('rejects fractional thresholds, invalid dates and reversed periods',()=>{
    const c=create();c.draft.minimum=3000.5;c.save();expect(c.drafts()).toEqual([]);
    c.draft.minimum=3000;c.draft.starts='2026-02-30';c.save();expect(c.drafts()).toEqual([]);
    c.draft.starts='2026-12-01';c.save();expect(c.drafts()).toEqual([]);
  });
  it('identity reset clears drafts, editor and messages',()=>{
    const c=create();c.save();c.open();c.reset();expect(c.drafts()).toEqual([]);expect(c.editorOpen()).toBe(false);expect(c.message()).toBe('');
  });
});
