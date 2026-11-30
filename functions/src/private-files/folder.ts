/**
 * The private Storage folder's name, and whether an object is in it, as storage.rules sees it
 * (isPrivateFolder): a folder named `private` in the first or second level of the path.
 * Pure, so a function that only needs the check does not load the signing code.
 */

/** The folder's name, at the bucket root or under the upload folder. */
export const PRIVATE_FOLDER = 'private';

/** Whether an object's full name in the bucket is inside a folder the rules close as private. */
export function inPrivateFolder(objectName: string): boolean {
    const [first, second, ...rest] = objectName.split('/');
    return (first === PRIVATE_FOLDER && second !== undefined) || (second === PRIVATE_FOLDER && rest.length > 0);
}
