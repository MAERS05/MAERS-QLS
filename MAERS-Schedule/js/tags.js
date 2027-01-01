import { tagRepository as svcTagRepository } from '../../common/js/tag-store.js'

const svcScheduleTags = {}
export const scheduleTags = svcScheduleTags

/** MAERS Schedule — 共享标签库中的分类查询和关联。 */
const tags = svcTagRepository.tagStore
svcScheduleTags.getCategoryTags = catKey => tags.list().filter(tag => tag.category === catKey).map(tag => tag.name)

svcScheduleTags.registerNewTag = (name, catKey) => tags.register(name, catKey)
